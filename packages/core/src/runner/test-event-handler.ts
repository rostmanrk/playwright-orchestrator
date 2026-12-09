import { inject, injectable } from 'inversify';
import type { TestItem, TestRunConfig, TestRunContext } from '../types/adapters.js';
import type { TestReportEvent } from '../types/reporter.js';
import { TestExecutionReporter } from './test-execution-reporter.js';
import type { Adapter } from '../adapters/adapter.js';
import { recordResult } from '../adapters/result-recording.js';
import { SYMBOLS } from '../symbols.js';
import type { Project } from '../types/test-info.js';
import { BatchOutcome, entryPassed, type BatchEntryOutcome, type BatchResult } from './batch-outcome.js';
import { toError } from '../helpers/error.js';

type HandlerResult = {
    onData: (data: any, isError: boolean) => void;
    /**
     * Saves the batch's results, then marks the batch failed when `error` is given, a result cannot be saved or
     * a test did not report, and passed otherwise. `exitCode` is `null` when Playwright did not exit normally.
     * Never rejects: a save error replaces `error` in the result.
     */
    onExit: (exitCode: number | null, error?: unknown) => Promise<BatchResult>;
};

export interface TestEventHandler {
    init(tests: TestItem[], config: TestRunConfig, batchName: string): HandlerResult;
}

export type TestEventHandlerFactory = (tests: TestItem[], config: TestRunConfig, batchName: string) => HandlerResult;

@injectable()
export class PlaywrightTestEventHandler implements TestEventHandler {
    private projects: Map<string, Project> = new Map();
    private batchOutcome!: BatchOutcome;
    private config!: TestRunConfig;

    constructor(
        @inject(SYMBOLS.RunContext) private readonly runContext: TestRunContext,
        @inject(SYMBOLS.Adapter) private readonly adapter: Adapter,
        @inject(SYMBOLS.TestExecutionReporter) private readonly reporter: TestExecutionReporter,
    ) {}

    public init(tests: TestItem[], config: TestRunConfig, batchName: string) {
        this.config = config;
        this.batchOutcome = new BatchOutcome(tests, config.projects);
        this.projects = new Map(config.projects.map((project) => [project.name, project]));
        this.reporter.batchStarted(batchName);
        for (const test of tests) {
            this.reporter.entryStarted(batchName, test);
        }

        const onData = (data: any, isError: boolean) => {
            let event: TestReportEvent;
            if (isError) return;
            try {
                event = JSON.parse(data.toString()) as TestReportEvent;
            } catch {
                this.reporter.error(`Failed to parse test report event`);
                return;
            }
            const { type } = event;
            if (type === 'begin') {
                this.handleBegin(event);
            } else if (type === 'end') {
                this.handleEnd(event);
            }
        };

        const onExit = async (exitCode: number | null, error?: unknown): Promise<BatchResult> => {
            const startError = error === undefined ? undefined : toError(error);
            let outcomes: BatchEntryOutcome[];
            try {
                outcomes = this.batchOutcome.finish();
            } catch (finishError) {
                this.reporter.batchFinished(batchName, false);
                return { outcomes: [], error: toError(finishError) };
            }
            const saves = await Promise.allSettled(
                outcomes.map((outcome) => this.completeTest(outcome, exitCode, startError)),
            );
            const saveFailure = saves.find((save) => save.status === 'rejected');
            if (saveFailure) {
                this.reporter.batchFinished(batchName, false);
                const saved = outcomes.filter((_, index) => saves[index].status === 'fulfilled');
                return { outcomes: saved, error: toError(saveFailure.reason) };
            }
            const ok = !startError && !outcomes.some(({ unreported }) => unreported);
            this.reporter.batchFinished(batchName, ok);
            return startError ? { outcomes, error: startError } : { outcomes };
        };

        return { onData, onExit };
    }

    private handleBegin(event: TestReportEvent) {
        const child = this.batchOutcome.begin(event);
        if (!child) {
            this.reporter.error(`Test with id ${event.test.testId} not found.`);
            return;
        }
        const { test, childId } = child;
        this.reporter.childStarted(test, childId, this.displayName(event, test));
    }

    private handleEnd(event: TestReportEvent) {
        const child = this.batchOutcome.end(event);
        if (!child?.settled) return;
        this.reporter.childSettled(child.test, child.childId, child.settled.ok);
    }

    private displayName(event: TestReportEvent, test: TestItem) {
        const {
            test: { titlePath, repeatEachIndex },
            result: { retry },
            project,
        } = event;
        let displayName = `[${project}] ${test.meta.file} > ${titlePath.join(' > ')}`;
        const repeatEach = this.projects.get(project)?.repeatEach ?? 1;
        if (repeatEach > 1) {
            displayName += ` (${repeatEachIndex + 1}/${repeatEach})`;
        }
        if (retry > 0) {
            displayName += ` (retry: ${retry})`;
        }
        return displayName;
    }

    private async completeTest(outcome: BatchEntryOutcome, exitCode: number | null, startError: Error | undefined) {
        const { test, status, duration, unreported, childIds } = outcome;
        if (unreported) {
            this.reporter.error(
                startError
                    ? `Test ${test.testId} did not run because the batch did not start: ${startError.message}. Marking it as failed.`
                    : `Test ${test.testId} did not report a result before Playwright exited with code ${exitCode}. Marking it as failed.`,
            );
            for (const childId of childIds) {
                this.reporter.childSettled(test, childId, false);
            }
        }
        const historyItem = { status, duration, updated: Date.now() };
        const { historyWindow } = this.config.options;
        await this.adapter.recordTestResult(this.runContext.runId, test, (testHistory) =>
            recordResult(testHistory, historyItem, historyWindow, test),
        );
        this.reporter.entryFinished(test, entryPassed(outcome));
    }
}
