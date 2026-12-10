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
import { TestExecutionReporter } from './test-execution-reporter.js';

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
        const teardowns: (() => Promise<void>)[] = [];
        let failure: { error: unknown } | undefined;
        try {
            if (!config.configFile) throw new Error('No config file provided');
            const playwrightConfig = await loadPlaywrightConfig(config.configFile);
            teardowns.push(() => this.browserManager.closeBrowsers());
            teardowns.push(() => this.webServerManager.stopServers());
            const browsersStarting = this.browserManager.runBrowsers(config);
            let browsers: Record<string, string>;
            try {
                [browsers] = await Promise.all([
                    browsersStarting,
                    this.webServerManager.startServers(playwrightConfig),
                ]);
            } catch (error) {
                // Web servers can be stopped while starting, but a browser still launching would be missed
                await browsersStarting.catch(() => {});
                throw error;
            }
            const tempConfigFile = await this.writeTempConfig(config.configFile, browsers, teardowns);
            const environment: Environment = { config, playwright: withConfig(this.playwrightCli, tempConfigFile) };
            teardowns.push(() => this.globalSetupManager.runGlobalTeardown(playwrightConfig));
            teardowns.push(() => this.globalSetupManager.runTeardownProjects(environment));
            await this.globalSetupManager.runSetup(environment, playwrightConfig);
            await body(environment);
        } catch (error) {
            failure = { error };
        }
        const teardownErrors: unknown[] = [];
        for (const teardown of teardowns.reverse()) {
            try {
                await teardown();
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
    private async writeTempConfig(
        file: string,
        browsers: Record<string, string>,
        teardowns: (() => Promise<void>)[],
    ): Promise<string> {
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
        teardowns.push(async () => {
            await rm(tempFile, { force: true });
            this.tempConfigFiles.delete(tempFile);
        });
        await writeFile(tempFile, content);
        return tempFile;
    }
}

/** A Playwright CLI that runs with `configFile` */
function withConfig(playwrightCli: PlaywrightCli, configFile: string): PlaywrightCli {
    return {
        supportsTestList: playwrightCli.supportsTestList,
        run: (args, onLine, env, signal) => playwrightCli.run([...args, '--config', configFile], onLine, env, signal),
    };
}
