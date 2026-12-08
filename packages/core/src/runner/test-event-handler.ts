import { inject, injectable } from 'inversify';
import type { TestItem, TestRunConfig, TestRunContext } from '../types/adapters.js';
import type { TestReportEvent } from '../types/reporter.js';
import { TestExecutionReporter } from './test-execution-reporter.js';
import type { Adapter } from '../adapters/adapter.js';
import { recordResult } from '../adapters/result-recording.js';
import { SYMBOLS } from '../symbols.js';
import { type Project, TestStatus } from '../types/test-info.js';
import { BatchOutcome, type BatchEntryOutcome } from './batch-outcome.js';

type HandlerResult = {
    onData: (data: any, isError: boolean) => void;
    /**
     * Saves the batch's results, then marks the batch failed when `error` is given or a test did not report,
     * and passed otherwise. `exitCode` is `null` when Playwright did not start or was killed.
     */
    onExit: (exitCode: number | null, error?: unknown) => Promise<void>;
};
type Resolver = { success: () => void; fail: (reason?: any) => void };

export interface TestEventHandler {
    init(tests: TestItem[], config: TestRunConfig, batchName: string): HandlerResult;
}

export type TestEventHandlerFactory = (tests: TestItem[], config: TestRunConfig, batchName: string) => HandlerResult;

@injectable()
export class PlaywrightTestEventHandler implements TestEventHandler {
    private readonly testResolvers: Map<string, Resolver> = new Map();
    private readonly childResolvers: Map<string, Resolver> = new Map();
    private readonly batchResolver: Resolver = { success: () => {}, fail: () => {} };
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
        this.reporter.addBatch(batchName, this.createBatchResolver());
        for (const test of tests) {
            this.reporter.addGroup(batchName, test, this.createTestPromise(test.testId));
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

        const onExit = async (exitCode: number | null, error?: unknown) => {
            try {
                const entryOutcomes = this.batchOutcome.finish();
                await Promise.all(entryOutcomes.map((entryOutcome) => this.completeTest(entryOutcome, exitCode)));
                if (error !== undefined) {
                    this.batchResolver.fail(error);
                } else if (entryOutcomes.some(({ unreported }) => unreported)) {
                    this.batchResolver.fail();
                } else {
                    this.batchResolver.success();
                }
            } catch (saveError) {
                this.batchResolver.fail(error ?? saveError);
                throw saveError;
            }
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
        const displayName = this.displayName(event, test);
        if (!this.childResolvers.has(childId)) {
            this.reporter.addTest(test, childId, displayName, this.createChildPromise(childId));
        } else {
            this.reporter.updateTestDisplayName(test.testId, childId, displayName);
        }
    }

    private handleEnd(event: TestReportEvent) {
        const child = this.batchOutcome.end(event);
        if (!child?.settled) return;
        const childResolver = this.childResolvers.get(child.childId);
        if (childResolver) {
            child.settled.ok ? childResolver.success() : childResolver.fail();
        }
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

    private async completeTest(
        { test, status, duration, unreported, childIds }: BatchEntryOutcome,
        exitCode: number | null,
    ) {
        if (unreported) {
            this.reporter.error(
                `Test ${test.testId} did not report a result before Playwright exited with code ${exitCode}. Marking it as failed.`,
            );
            for (const childId of childIds) {
                this.childResolvers.get(childId)?.fail();
            }
        }
        const historyItem = { status, duration, updated: Date.now() };
        const { historyWindow } = this.config.options;
        await this.adapter.recordTestResult(this.runContext.runId, test, (testHistory) =>
            recordResult(testHistory, historyItem, historyWindow, test),
        );
        const { success, fail } = this.testResolvers.get(test.testId)!;
        if (status === TestStatus.Passed) {
            success();
        } else {
            fail();
        }
    }

    private createBatchResolver() {
        return new Promise<void>((resolve, reject) => {
            this.batchResolver.success = resolve;
            this.batchResolver.fail = reject;
        });
    }

    private createTestPromise = (id: string) =>
        new Promise<void>((resolve, reject) => {
            this.testResolvers.set(id, { success: resolve, fail: reject });
        });

    private createChildPromise = (id: string) =>
        new Promise<void>((resolve, reject) => {
            this.childResolvers.set(id, { success: resolve, fail: reject });
        });
}
