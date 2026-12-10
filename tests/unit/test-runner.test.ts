import { afterEach, describe, it, expect, vi } from 'vitest';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { TestRunner } from '../../packages/core/src/runner/test-runner.js';
import type { ShardHandler } from '../../packages/core/src/adapters/shard-handler.js';
import type { ShardEnvironment, Environment } from '../../packages/core/src/runner/shard-environment.js';
import type { BatchClaimer } from '../../packages/core/src/batch/batch-claimer.js';
import type { BatchContext, BatchProcess } from '../../packages/core/src/runner/batch-process.js';
import type { BatchEntryOutcome, BatchResult } from '../../packages/core/src/runner/batch-outcome.js';
import type { TestExecutionReporter } from '../../packages/core/src/runner/test-execution-reporter.js';
import type { PlaywrightCli } from '../../packages/core/src/helpers/playwright-cli.js';
import type { OnInterrupt } from '../../packages/core/src/helpers/register-on-exit.js';
import type { TestRunConfig } from '../../packages/core/src/types/adapters.js';
import { TestStatus } from '../../packages/core/src/types/test-info.js';
import { cliVersion } from '../../packages/core/src/commands/version.js';
import { makeConfig, makeTestItem } from '../utils/factories.js';

vi.mock('../../packages/core/src/helpers/register-on-exit.js', () => ({ registerOnExit: vi.fn() }));

type Interrupt = (signal: NodeJS.Signals) => void;

interface RunnerOptions {
    /** The CLI version the run was created with; the current one by default */
    version?: string;
    supportsTestList?: boolean;
    heartbeatInterval?: number;
    /** What each batch process resolves, in claim order; the queue is empty after the last */
    batches?: BatchResult[];
    setupError?: Error;
    /** Runs while the environment sets up, before any batch is claimed */
    duringSetup?: (interrupt: Interrupt) => void;
    /** Runs while each batch process runs */
    duringBatch?: () => Promise<void>;
}

const tempFolders: string[] = [];

afterEach(() => {
    for (const folder of tempFolders.splice(0)) {
        rmSync(folder, { recursive: true, force: true });
    }
    process.exitCode = undefined;
    vi.restoreAllMocks();
});

function outcome(testId: string, status: TestStatus): BatchEntryOutcome {
    return { test: makeTestItem(testId), status, duration: 100, unreported: false, childIds: [testId] };
}

/** A runner whose collaborators record each step in `steps` */
function makeRunner(options: RunnerOptions = {}) {
    const steps: string[] = [];
    const outputFolder = mkdtempSync(path.join(tmpdir(), 'test-runner-'));
    tempFolders.push(outputFolder);
    writeFileSync(path.join(outputFolder, 'report-from-last-run.zip'), '');
    const config = makeConfig({ version: options.version ?? cliVersion });
    let interruptHandler: Interrupt | undefined;
    const interrupt: Interrupt = (signal) => interruptHandler?.(signal);

    const shardHandler = {
        startShard: vi.fn(() => {
            steps.push(existsSync(outputFolder) ? 'startShard with previous output' : 'startShard');
            return Promise.resolve(config);
        }),
        heartbeat: vi.fn(() => {
            steps.push('heartbeat');
            return Promise.resolve();
        }),
        // Takes a few ms, so a heartbeat that is still running beats while the shard finishes
        finishShard: vi.fn(async () => {
            steps.push('finishShard');
            await new Promise((resolve) => setTimeout(resolve, 10));
        }),
    } as unknown as ShardHandler;
    const shardEnvironment = {
        run: vi.fn(async (runConfig: TestRunConfig, body: (environment: Environment) => Promise<void>) => {
            steps.push('startEnvironment');
            try {
                options.duringSetup?.(interrupt);
                if (options.setupError) throw options.setupError;
                await body({ config: runConfig, playwright: environmentPlaywright });
            } finally {
                steps.push('stopEnvironment');
            }
        }),
    } as unknown as ShardEnvironment;
    const queue = [...(options.batches ?? [])];
    const batchClaimer = {
        claimNextBatch: vi.fn(() => {
            steps.push('claim');
            return Promise.resolve(queue.shift()?.outcomes.map(({ test }) => test));
        }),
    } as unknown as BatchClaimer;
    const batchContexts: BatchContext[] = [];
    const batchProcess = {
        run: vi.fn(async (_tests: unknown, batchNumber: number, context: BatchContext) => {
            steps.push(`batch ${batchNumber}`);
            batchContexts.push(context);
            await options.duringBatch?.();
            return options.batches![batchNumber - 1];
        }),
    } as unknown as BatchProcess;
    const reporter = {
        warn: vi.fn(),
        error: vi.fn(),
        printSummary: vi.fn(() => {
            steps.push('printSummary');
        }),
    } as unknown as TestExecutionReporter;
    const playwrightCli = { supportsTestList: options.supportsTestList ?? true } as PlaywrightCli;
    const environmentPlaywright = { supportsTestList: true } as PlaywrightCli;
    const onInterrupt: OnInterrupt = vi.fn((handler) => {
        steps.push('listen');
        interruptHandler = handler;
        return () => {};
    });

    const runner = new TestRunner(
        {
            runId: 'run-id',
            shardId: 'shard-id',
            outputFolder,
            heartbeatInterval: options.heartbeatInterval ?? 60 * 60 * 1000,
            heartbeatTimeout: 2 * 60 * 60 * 1000,
        },
        shardHandler,
        shardEnvironment,
        batchClaimer,
        reporter,
        batchProcess,
        playwrightCli,
        onInterrupt,
    );
    return { runner, steps, reporter, config, batchContexts, environmentPlaywright };
}

describe('TestRunner.runTests', () => {
    it('removes the previous output, runs every batch in the environment, then prints the summary and finishes the shard', async () => {
        const passedA = outcome('a', TestStatus.Passed);
        const passedB = outcome('b', TestStatus.Passed);
        const { runner, steps, reporter, config, batchContexts, environmentPlaywright } = makeRunner({
            batches: [{ outcomes: [passedA] }, { outcomes: [passedB] }],
        });

        await expect(runner.runTests()).resolves.toBe(true);

        expect(steps).toEqual([
            'startShard',
            'listen',
            'startEnvironment',
            'claim',
            'batch 1',
            'claim',
            'batch 2',
            'claim',
            'stopEnvironment',
            'printSummary',
            'finishShard',
        ]);
        expect(reporter.printSummary).toHaveBeenCalledWith([passedA, passedB]);
        for (const context of batchContexts) {
            expect(context.config).toBe(config);
            expect(context.playwright).toBe(environmentPlaywright);
        }
    });

    it('resolves false when a test failed', async () => {
        const { runner } = makeRunner({
            batches: [{ outcomes: [outcome('a', TestStatus.Passed), outcome('b', TestStatus.Failed)] }],
        });

        await expect(runner.runTests()).resolves.toBe(false);
    });

    it('prints the summary and finishes the shard when the environment fails to set up', async () => {
        const { runner, steps, reporter } = makeRunner({ setupError: new Error('browser failed to launch') });

        await expect(runner.runTests()).rejects.toThrow('browser failed to launch');

        expect(steps).toEqual([
            'startShard',
            'listen',
            'startEnvironment',
            'stopEnvironment',
            'printSummary',
            'finishShard',
        ]);
        expect(reporter.printSummary).toHaveBeenCalledWith([]);
    });

    it('keeps the outcomes of a failed batch in the summary and claims no more batches', async () => {
        const failedA = outcome('a', TestStatus.Failed);
        const { runner, steps, reporter } = makeRunner({
            batches: [{ outcomes: [failedA], error: new Error('result not saved') }, { outcomes: [] }],
        });

        await expect(runner.runTests()).rejects.toThrow('result not saved');

        expect(steps).toEqual([
            'startShard',
            'listen',
            'startEnvironment',
            'claim',
            'batch 1',
            'stopEnvironment',
            'printSummary',
            'finishShard',
        ]);
        expect(reporter.printSummary).toHaveBeenCalledWith([failedA]);
    });

    it('claims no batch but finishes the shard when interrupted during setup', async () => {
        const { runner, steps, reporter } = makeRunner({
            batches: [{ outcomes: [outcome('a', TestStatus.Passed)] }],
            duringSetup: (interrupt) => interrupt('SIGINT'),
        });

        await runner.runTests();

        expect(reporter.warn).toHaveBeenCalledWith(expect.stringContaining('Received SIGINT'));
        expect(steps).toEqual([
            'startShard',
            'listen',
            'startEnvironment',
            'stopEnvironment',
            'printSummary',
            'finishShard',
        ]);
    });

    it('aborts the signal of a running batch when interrupted', async () => {
        let interruptDuringBatch: Interrupt | undefined;
        const { runner, batchContexts } = makeRunner({
            batches: [{ outcomes: [outcome('a', TestStatus.Passed)] }],
            duringSetup: (interrupt) => {
                interruptDuringBatch = interrupt;
            },
            duringBatch: () => {
                interruptDuringBatch!('SIGINT');
                return Promise.resolve();
            },
        });

        await runner.runTests();

        expect(batchContexts).toHaveLength(1);
        expect(batchContexts[0].signal.aborted).toBe(true);
    });

    it('starts listening for interrupts after the shard starts and before the environment starts', async () => {
        const { runner, steps } = makeRunner();

        await runner.runTests();

        expect(steps.indexOf('listen')).toBe(steps.indexOf('startShard') + 1);
        expect(steps.indexOf('listen')).toBeLessThan(steps.indexOf('startEnvironment'));
    });

    it('stops without listening, a heartbeat, the environment or finishing the shard when the run was created by another version', async () => {
        vi.spyOn(console, 'error').mockImplementation(() => {});
        const { runner, steps } = makeRunner({ version: '0.0.0-other', heartbeatInterval: 1 });

        await expect(runner.runTests()).resolves.toBe(false);
        await new Promise((resolve) => setTimeout(resolve, 20));

        expect(process.exitCode).toBe(1);
        expect(steps).toEqual(['startShard']);
    });

    it('warns when Playwright cannot select tests with --test-list', async () => {
        const { runner, reporter } = makeRunner({ supportsTestList: false });

        await runner.runTests();

        expect(reporter.warn).toHaveBeenCalledWith(expect.stringContaining('older than 1.56'));
    });

    it('beats while batches run and stops beating before the shard finishes', async () => {
        const holder: { steps?: string[] } = {};
        const { runner, steps } = makeRunner({
            heartbeatInterval: 1,
            batches: [{ outcomes: [outcome('a', TestStatus.Passed)] }],
            duringBatch: () => vi.waitFor(() => expect(holder.steps).toContain('heartbeat')),
        });
        holder.steps = steps;

        await runner.runTests();
        await new Promise((resolve) => setTimeout(resolve, 20));

        expect(steps.lastIndexOf('heartbeat')).toBeLessThan(steps.indexOf('finishShard'));
    });
});
