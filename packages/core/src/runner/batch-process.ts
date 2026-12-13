import { rm, writeFile } from 'node:fs/promises';
import { rmSync } from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import * as uuid from 'uuid';
import { inject, injectable } from 'inversify';
import type { TestItem, TestRunConfig, TestRunContext } from '../types/adapters.js';
import type { TestReportEvent } from '../types/reporter.js';
import { SYMBOLS } from '../symbols.js';
import type { PlaywrightCli } from '../helpers/playwright-cli.js';
import type { Adapter } from '../adapters/adapter.js';
import { recordResult } from '../adapters/result-recording.js';
import { registerOnExit } from '../helpers/register-on-exit.js';
import { buildTestList, canSelectWithTestList } from '../helpers/test-list.js';
import { makeGrepPatterns } from '../helpers/regex.js';
import { toError } from '../helpers/error.js';
import { BatchOutcome, type BatchEntryOutcome, type BatchResult } from './batch-outcome.js';
import { TestExecutionReporter, type BatchProgress } from './test-execution-reporter.js';
import type { Environment } from './shard-environment.js';

export interface BatchContext extends Environment {
    /** Aborting interrupts Playwright with SIGINT */
    signal: AbortSignal;
}

/** How Playwright ended: `exitCode` is `null` when it did not exit normally */
interface PlaywrightEnd {
    exitCode: number | null;
    startError?: Error;
    /** The shard was interrupted before Playwright exited normally */
    interrupted?: boolean;
}

interface RunningBatch {
    config: TestRunConfig;
    outcome: BatchOutcome;
    progress: BatchProgress;
}

@injectable()
export class BatchProcess {
    private readonly testListFiles = new Set<string>();

    constructor(
        @inject(SYMBOLS.RunContext) private readonly runContext: TestRunContext,
        @inject(SYMBOLS.Adapter) private readonly adapter: Adapter,
        @inject(SYMBOLS.TestExecutionReporter) private readonly reporter: TestExecutionReporter,
    ) {
        registerOnExit(() => {
            for (const file of this.testListFiles) {
                rmSync(file, { force: true });
            }
            this.testListFiles.clear();
        });
    }

    /**
     * Runs the batch in one Playwright process, decides each test's status from its events and records it.
     * Never rejects: a batch that cannot start, run or save resolves with `error`. When the batch outcome cannot
     * be built or the batch cannot be shown, Playwright is not started, no result is saved and the tests stay claimed.
     */
    async run(
        tests: TestItem[],
        batchNumber: number,
        { config, playwright, signal }: BatchContext,
    ): Promise<BatchResult> {
        let batch: RunningBatch;
        try {
            batch = this.startBatch(tests, batchNumber, config);
        } catch (error) {
            return { outcomes: [], error: toError(error) };
        }

        const batchId = uuid.v7();
        const batchArtifact = path.relative(process.cwd(), `${this.runContext.outputFolder}/${batchId}.zip`);
        const testListFile = path.join(tmpdir(), `playwright-orchestrator-${batchId}.test-list.txt`);
        this.testListFiles.add(testListFile);
        let exitCode: number | null;
        try {
            const selection = await this.selectTests(tests, testListFile, playwright);
            exitCode = await playwright.run(
                this.buildArgs(tests, config, selection),
                (line, isError) => this.handleLine(batch, line, isError),
                {
                    ...process.env,
                    PLAYWRIGHT_BLOB_OUTPUT_FILE: batchArtifact,
                    PLAYWRIGHT_ORCHESTRATOR_GROUPING: config.options.grouping,
                },
                signal,
            );
        } catch (error) {
            // The test list could not be written or Playwright did not start: save the batch's tests as failed
            return await this.finish(batch, { exitCode: null, startError: toError(error) });
        } finally {
            // A file left behind is removed again on exit
            await rm(testListFile, { force: true }).then(
                () => this.testListFiles.delete(testListFile),
                () => {},
            );
        }
        return this.finish(batch, { exitCode, interrupted: exitCode === null && signal.aborted });
    }

    private startBatch(tests: TestItem[], batchNumber: number, config: TestRunConfig): RunningBatch {
        const outcome = new BatchOutcome(tests, config.projects);
        const progress = this.reporter.startBatch(`Batch ${batchNumber}`, tests, config.projects);
        return { config, outcome, progress };
    }

    /** Arguments that make Playwright run exactly the batch's tests */
    private async selectTests(tests: TestItem[], testListFile: string, playwright: PlaywrightCli): Promise<string[]> {
        if (!playwright.supportsTestList || !canSelectWithTestList(tests)) {
            return ['--grep', tests.flatMap(({ meta }) => makeGrepPatterns(meta)).join('|')];
        }
        await writeFile(testListFile, buildTestList(tests));
        return ['--test-list', testListFile];
    }

    private buildArgs(tests: TestItem[], config: TestRunConfig, selection: string[]): string[] {
        const args = [];
        const projects = new Set<string>();
        for (const test of tests) {
            for (const project of test.meta.projects) {
                projects.add(project);
            }
        }
        args.push(...selection);
        args.push(...config.args);
        args.push('--workers', '1');
        args.push('--reporter', 'blob,@playwright-orchestrator/core/test-result-reporter');
        for (const project of projects) {
            args.push('--project', project);
        }
        return args;
    }

    private handleLine(batch: RunningBatch, line: string, isError: boolean) {
        if (isError) return;
        let event: TestReportEvent;
        try {
            event = JSON.parse(line) as TestReportEvent;
        } catch {
            this.reporter.error(`Failed to parse test report event`);
            return;
        }
        try {
            if (!batch.outcome.includes(event.test.testId)) {
                if (event.type === 'begin') this.reporter.error(`Test with id ${event.test.testId} not found.`);
                return;
            }
            if (event.type === 'end') batch.outcome.end(event);
            batch.progress.event(event);
        } catch (error) {
            this.reporter.error(`Failed to handle test report event: ${toError(error).message}`);
        }
    }

    /**
     * Saves the batch's results, then marks the batch failed when Playwright did not start, a result cannot be
     * saved or a test did not report.
     */
    private async finish(batch: RunningBatch, end: PlaywrightEnd): Promise<BatchResult> {
        const { startError } = end;
        let outcomes: BatchEntryOutcome[];
        try {
            outcomes = batch.outcome.finish();
        } catch (finishError) {
            batch.progress.finish(false, []);
            return { outcomes: [], error: toError(finishError) };
        }
        const saves = await Promise.allSettled(outcomes.map((outcome) => this.saveEntry(batch, outcome, end)));
        const saveFailure = saves.find((save) => save.status === 'rejected');
        if (saveFailure) {
            const saved = outcomes.filter((_, index) => saves[index].status === 'fulfilled');
            batch.progress.finish(false, saved);
            return { outcomes: saved, error: toError(saveFailure.reason) };
        }
        const ok = !startError && !outcomes.some(({ unreported }) => unreported);
        batch.progress.finish(ok, outcomes);
        return startError ? { outcomes, error: startError } : { outcomes };
    }

    private async saveEntry(batch: RunningBatch, outcome: BatchEntryOutcome, end: PlaywrightEnd) {
        const { test, status, duration, unreported } = outcome;
        if (unreported) {
            this.reporter.error(`${unreportedReason(test, end)} Marking it as failed.`);
        }
        const historyItem = { status, duration, updated: Date.now() };
        const { historyWindow } = batch.config.options;
        await this.adapter.recordTestResult(this.runContext.runId, test, (testHistory) =>
            recordResult(testHistory, historyItem, historyWindow, test),
        );
    }
}

function unreportedReason({ testId }: TestItem, { exitCode, startError, interrupted }: PlaywrightEnd): string {
    if (startError) return `Test ${testId} did not run because the batch did not start: ${startError.message}.`;
    if (interrupted) return `Test ${testId} did not report a result before the shard was interrupted.`;
    return `Test ${testId} did not report a result before Playwright exited with code ${exitCode}.`;
}
