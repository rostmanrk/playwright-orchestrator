import { rm, writeFile } from 'node:fs/promises';
import { rmSync } from 'node:fs';
import path from 'node:path';
import * as uuid from 'uuid';
import { inject, injectable } from 'inversify';
import type { TestRunConfig } from '../types/adapters.js';
import { SYMBOLS } from '../symbols.js';
import { PlaywrightConfigLoader } from '../helpers/playwright-config.js';
import { registerOnExit } from '../helpers/register-on-exit.js';
import { toError } from '../helpers/error.js';
import { BrowserManager } from './browser-manager.js';
import { WebServerManager } from './web-server-manager.js';
import { GlobalSetupManager } from './global-setup-manager.js';
import { TestExecutionReporter } from './test-execution-reporter.js';

export interface Environment {
    /** The run config with `configFile` pointing at the temporary config */
    config: TestRunConfig;
    /** Browser server endpoints by project name */
    browsers: Record<string, string>;
}

@injectable()
export class ShardEnvironment {
    private readonly tempConfigFiles = new Set<string>();

    constructor(
        @inject(SYMBOLS.TestExecutionReporter) private readonly reporter: TestExecutionReporter,
        @inject(SYMBOLS.PlaywrightConfigLoader) private readonly configLoader: PlaywrightConfigLoader,
        @inject(SYMBOLS.BrowserManager) private readonly browserManager: BrowserManager,
        @inject(SYMBOLS.WebServerManager) private readonly webServerManager: WebServerManager,
        @inject(SYMBOLS.GlobalSetupManager) private readonly globalSetupManager: GlobalSetupManager,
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
            await this.configLoader.loadPlaywrightConfig(config.configFile);
            teardowns.push(() => this.browserManager.closeBrowsers());
            teardowns.push(() => this.webServerManager.stopServers());
            const browsersStarting = this.browserManager.runBrowsers(config);
            let browsers: Record<string, string>;
            try {
                [browsers] = await Promise.all([browsersStarting, this.webServerManager.startServers()]);
            } catch (error) {
                // Web servers can be stopped while starting, but a browser still launching would be missed
                await browsersStarting.catch(() => {});
                throw error;
            }
            const environment = {
                config: { ...config, configFile: await this.writeTempConfig(config.configFile, teardowns) },
                browsers,
            };
            teardowns.push(() => this.globalSetupManager.runGlobalTeardown());
            teardowns.push(() => this.globalSetupManager.runTeardownProjects(environment.config, environment.browsers));
            await this.globalSetupManager.runSetup(environment.config, environment.browsers);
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
        file: string | undefined,
        teardowns: (() => Promise<void>)[],
    ): Promise<string | undefined> {
        if (!file) return;
        const content = `
import config from '${path.resolve(file).replace(/\\/g, '/')}';

const browsers: Record<string, string> = JSON.parse(process.env.PLAYWRIGHT_ORCHESTRATOR_BROWSERS ?? '{}');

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
