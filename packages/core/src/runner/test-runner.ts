import type { TestRunContext } from '../types/adapters.js';
import { rm } from 'node:fs/promises';
import { TestExecutionReporter } from './test-execution-reporter.js';
import { injectable, inject } from 'inversify';
import type { ShardHandler } from '../adapters/shard-handler.js';
import { BatchClaimer } from '../batch/batch-claimer.js';
import { SYMBOLS } from '../symbols.js';
import { playwrightVersion, type PlaywrightCli } from '../helpers/playwright-cli.js';
import { BatchProcess } from './batch-process.js';
import { cliVersion } from '../commands/version.js';
import { registerOnInterrupt } from '../helpers/register-on-exit.js';
import { runBatches } from './batch-loop.js';
import { startHeartbeat } from './heartbeat.js';
import { entryPassed, type BatchEntryOutcome } from './batch-outcome.js';
import { ShardEnvironment, type Environment } from './shard-environment.js';

@injectable()
export class TestRunner {
    private readonly outcomes: BatchEntryOutcome[] = [];
    private readonly interruption = new AbortController();

    constructor(
        @inject(SYMBOLS.RunContext) private readonly runContext: TestRunContext,
        @inject(SYMBOLS.ShardHandler) private readonly shardHandler: ShardHandler,
        @inject(SYMBOLS.ShardEnvironment) private readonly shardEnvironment: ShardEnvironment,
        @inject(SYMBOLS.BatchClaimer) private readonly batchClaimer: BatchClaimer,
        @inject(SYMBOLS.TestExecutionReporter) private readonly reporter: TestExecutionReporter,
        @inject(SYMBOLS.BatchProcess) private readonly batchProcess: BatchProcess,
        @inject(SYMBOLS.PlaywrightCli) private readonly playwrightCli: PlaywrightCli,
    ) {}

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
            await this.shardEnvironment.run(config, (environment) => this.runTestsUntilAvailable(environment));
        } finally {
            await stopHeartbeat();
            this.reporter.printSummary(this.outcomes);
            await this.shardHandler.finishShard();
        }
        return this.outcomes.every(entryPassed);
    }

    private async removePreviousOutput() {
        await rm(this.runContext.outputFolder, { recursive: true, force: true, maxRetries: 5 });
    }

    private async runTestsUntilAvailable({ config, browsers }: Environment) {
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
}
