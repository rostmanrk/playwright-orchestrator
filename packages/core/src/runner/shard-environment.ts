import { rm, writeFile } from 'node:fs/promises';
import { rmSync } from 'node:fs';
import path from 'node:path';
import * as uuid from 'uuid';
import { inject, injectable } from 'inversify';
import type { TestRunConfig } from '../types/adapters.js';
import { SYMBOLS } from '../symbols.js';
import { loadPlaywrightConfig } from '../helpers/playwright-config.js';
import type { PlaywrightCli } from '../helpers/playwright-cli.js';
import { registerOnExit } from '../helpers/register-on-exit.js';
import { toError } from '../helpers/error.js';
import { BrowserManager } from './browser-manager.js';
import { WebServerManager } from './web-server-manager.js';
import { GlobalSetupManager } from './global-setup-manager.js';
import { SetupProjectManager } from './setup-project-manager.js';
import { TestExecutionReporter } from './test-execution-reporter.js';
import type { EnvironmentPart } from './environment-part.js';

export interface Environment {
    config: TestRunConfig;
    /** Runs Playwright with the temporary config, which points projects at the shard's browser servers */
    playwright: PlaywrightCli;
}

@injectable()
export class ShardEnvironment {
    private readonly tempConfigFiles = new Set<string>();

    constructor(
        @inject(SYMBOLS.TestExecutionReporter) private readonly reporter: TestExecutionReporter,
        @inject(SYMBOLS.BrowserManager) private readonly browserManager: BrowserManager,
        @inject(SYMBOLS.WebServerManager) private readonly webServerManager: WebServerManager,
        @inject(SYMBOLS.GlobalSetupManager) private readonly globalSetupManager: GlobalSetupManager,
        @inject(SYMBOLS.SetupProjectManager) private readonly setupProjectManager: SetupProjectManager,
        @inject(SYMBOLS.PlaywrightCli) private readonly playwrightCli: PlaywrightCli,
    ) {
        registerOnExit(() => {
            for (const file of this.tempConfigFiles) {
                rmSync(file, { force: true });
            }
            this.tempConfigFiles.clear();
        });
    }

    /**
     * Starts the environment, runs `body` in it, then tears down whatever started, even when a step fails.
     * Throws the first error of setup or `body`; otherwise the first teardown error. Other teardown errors are reported.
     */
    async run(config: TestRunConfig, body: (environment: Environment) => Promise<void>): Promise<void> {
        const stops: (() => Promise<void>)[] = [];
        const start = <T>(part: EnvironmentPart<T>): Promise<T> => {
            stops.push(() => part.stop());
            return part.ready;
        };
        let failure: { error: unknown } | undefined;
        try {
            if (!config.configFile) throw new Error('No config file provided');
            const playwrightConfig = await loadPlaywrightConfig(config.configFile);
            const [browsers] = await Promise.all([
                start(this.browserManager.start(config.projects)),
                start(this.webServerManager.start(playwrightConfig)),
            ]);
            const tempConfigFile = await start(this.writeTempConfig(config.configFile, browsers));
            const environment: Environment = { config, playwright: withConfig(this.playwrightCli, tempConfigFile) };
            await start(this.globalSetupManager.start(playwrightConfig));
            await start(this.setupProjectManager.start(environment));
            await body(environment);
        } catch (error) {
            failure = { error };
        }
        const teardownErrors: unknown[] = [];
        for (const stop of stops.reverse()) {
            try {
                await stop();
            } catch (error) {
                teardownErrors.push(error);
            }
        }
        if (failure) {
            this.reportTeardownErrors(teardownErrors);
            throw failure.error;
        }
        if (teardownErrors.length > 0) {
            this.reportTeardownErrors(teardownErrors.slice(1));
            throw teardownErrors[0];
        }
    }

    private reportTeardownErrors(errors: unknown[]) {
        for (const error of errors) {
            this.reporter.error(`Teardown failed: ${toError(error).message}`);
        }
    }

    /** Writes a config that disables what the shard runs itself and points projects at the browser servers */
    private writeTempConfig(file: string, browsers: Record<string, string>): EnvironmentPart<string> {
        const content = `
import config from '${path.resolve(file).replace(/\\/g, '/')}';

const browsers: Record<string, string> = ${JSON.stringify(browsers)};

config.webServer = undefined;
config.globalSetup = undefined;
config.globalTeardown = undefined;
for (const project of config?.projects ?? []) {
    if (!project.use) project.use = {};
    const wsEndpoint = browsers[project.name!];
    if (wsEndpoint) {
        if (!project.use.connectOptions) project.use.connectOptions = {};
        project.use.connectOptions.wsEndpoint = wsEndpoint;
    }
    project.dependencies = [];
    project.teardown = undefined;
}

export default config;`;

        const tempFile = path.join(path.dirname(path.resolve(file)), `.playwright-${uuid.v7()}.config.tmp.ts`);
        this.tempConfigFiles.add(tempFile);
        const ready = writeFile(tempFile, content).then(() => tempFile);
        return {
            ready,
            stop: async () => {
                await ready.catch(() => {});
                await rm(tempFile, { force: true });
                this.tempConfigFiles.delete(tempFile);
            },
        };
    }
}

/** A Playwright CLI that runs with `configFile` */
function withConfig(playwrightCli: PlaywrightCli, configFile: string): PlaywrightCli {
    return {
        supportsTestList: playwrightCli.supportsTestList,
        run: (args, onLine, env, signal) => playwrightCli.run([...args, '--config', configFile], onLine, env, signal),
    };
}
