import type { TestRunConfig, TestRunContext } from '../types/adapters.js';
import { rm, writeFile } from 'node:fs/promises';
import { rmSync } from 'node:fs';
import { TestExecutionReporter } from './test-execution-reporter.js';
import path from 'node:path';
import * as uuid from 'uuid';
import { injectable, inject } from 'inversify';
import type { ShardHandler } from '../adapters/shard-handler.js';
import { BatchClaimer } from '../batch/batch-claimer.js';
import { BrowserManager } from './browser-manager.js';
import { WebServerManager } from './web-server-manager.js';
import { GlobalSetupManager } from './global-setup-manager.js';
import { SYMBOLS } from '../symbols.js';
import { playwrightVersion, type PlaywrightCli } from '../helpers/playwright-cli.js';
import { BatchProcess } from './batch-process.js';
import { cliVersion } from '../commands/version.js';
import { registerOnExit, registerOnInterrupt } from '../helpers/register-on-exit.js';
import { PlaywrightConfigLoader } from '../helpers/playwright-config.js';
import { runBatches } from './batch-loop.js';
import { startHeartbeat } from './heartbeat.js';
import { entryPassed, type BatchEntryOutcome } from './batch-outcome.js';

@injectable()
export class TestRunner {
    private cleanupFs = new Set<string>();
    private readonly outcomes: BatchEntryOutcome[] = [];
    private readonly interruption = new AbortController();

    constructor(
        @inject(SYMBOLS.RunContext) private readonly runContext: TestRunContext,
        @inject(SYMBOLS.ShardHandler) private readonly shardHandler: ShardHandler,
        @inject(SYMBOLS.BrowserManager) private readonly browserManager: BrowserManager,
        @inject(SYMBOLS.WebServerManager) private readonly webServerManager: WebServerManager,
        @inject(SYMBOLS.GlobalSetupManager) private readonly globalSetupManager: GlobalSetupManager,
        @inject(SYMBOLS.BatchClaimer) private readonly batchClaimer: BatchClaimer,
        @inject(SYMBOLS.TestExecutionReporter) private readonly reporter: TestExecutionReporter,
        @inject(SYMBOLS.BatchProcess) private readonly batchProcess: BatchProcess,
        @inject(SYMBOLS.PlaywrightCli) private readonly playwrightCli: PlaywrightCli,
        @inject(SYMBOLS.PlaywrightConfigLoader) private readonly configLoader: PlaywrightConfigLoader,
    ) {
        registerOnExit(() => {
            this.cleanupTemp();
        });
    }

    async runTests(): Promise<boolean> {
        await this.removePreviousOutput();
        const config = await this.shardHandler.startShard();
        if (config.version !== cliVersion) {
            console.error(
                `Version mismatch: Orchestrator CLI version is ${cliVersion} but test run was created with version ${config.version}. Please make sure to use the same version of Playwright Orchestrator across all your machines.`,
            );
            process.exitCode = 1;
            return false;
        }
        if (!this.playwrightCli.supportsTestList) {
            this.reporter.warn(
                `Playwright ${playwrightVersion} is deprecated. Support for Playwright older than 1.56 will be removed in a future release. ` +
                    'Until then tests are selected with --grep, which is less exact than --test-list. Please upgrade Playwright.',
            );
        }
        const stopHeartbeat = startHeartbeat(
            () => this.shardHandler.heartbeat(),
            this.runContext.heartbeatInterval,
            (message) => this.reporter.warn(message),
        );
        try {
            await this.setupAndRunTests(config);
        } finally {
            await stopHeartbeat();
            this.reporter.printSummary(this.outcomes);
            await this.shardHandler.finishShard();
        }
        return this.outcomes.every(entryPassed);
    }

    private async setupAndRunTests(config: TestRunConfig) {
        await this.configLoader.loadPlaywrightConfig(config.configFile);
        const [browsers] = await Promise.all([
            this.browserManager.runBrowsers(config),
            this.webServerManager.startServers(),
        ]);
        config.configFile = await this.createTempConfig(config.configFile);
        if (config.configFile) {
            this.cleanupFs.add(config.configFile);
        }
        try {
            await this.globalSetupManager.runSetup(config, browsers);
            await this.runTestsUntilAvailable(config, browsers);
        } finally {
            await this.globalSetupManager.runTeardown(config, browsers);
        }
    }

    private cleanupTemp() {
        for (const entry of this.cleanupFs) {
            rmSync(entry, { force: true, recursive: true });
        }
        this.cleanupFs.clear();
    }

    private async removePreviousOutput() {
        await rm(this.runContext.outputFolder, { recursive: true, force: true, maxRetries: 5 });
    }

    private async runTestsUntilAvailable(config: TestRunConfig, browsers: Record<string, string>) {
        const removeInterruptHandler = registerOnInterrupt((signal) => {
            this.reporter.warn(`Received ${signal}, stopping running tests. Send it again to exit immediately.`);
            this.interruption.abort();
        });
        try {
            await runBatches({
                workers: config.workers,
                claimNextBatch: () => this.batchClaimer.claimNextBatch(config),
                runBatch: async (batch, batchNumber) => {
                    const result = await this.batchProcess.run(batch, batchNumber, {
                        config,
                        browsers,
                        signal: this.interruption.signal,
                    });
                    this.outcomes.push(...result.outcomes);
                    if (result.error) throw result.error;
                },
                signal: this.interruption.signal,
                reportError: (message) => this.reporter.error(message),
            });
        } finally {
            removeInterruptHandler();
        }
    }

    private async createTempConfig(file: string | undefined): Promise<string | undefined> {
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
        await writeFile(tempFile, content);
        return tempFile;
    }
}
