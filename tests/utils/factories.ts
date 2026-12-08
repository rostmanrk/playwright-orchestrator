import type { BaseOptions, TestItem, TestRunConfig } from '../../packages/core/src/types/adapters.js';
import { BatchMode, Grouping } from '../../packages/core/src/types/adapters.js';
import type { Project } from '../../packages/core/src/types/test-info.js';
import type { TestReportEvent } from '../../packages/core/src/types/reporter.js';

export type TestItemOverrides = Partial<Omit<TestItem, 'meta'>> & { meta?: Partial<TestItem['meta']> };

/** A test in `tests/foo.spec.ts` of the `chrome` project; `meta.titlePath` defaults to `[testId]` */
export function makeTestItem(testId: string, { meta, ...overrides }: TestItemOverrides = {}): TestItem {
    return {
        testId,
        order: 0,
        timeout: 5000,
        ema: 0,
        ...overrides,
        meta: {
            file: 'tests/foo.spec.ts',
            position: '1:1',
            projects: ['chrome'],
            annotations: [],
            titlePath: [testId],
            ...meta,
        },
    };
}

export function makeProject(name: string, overrides: Partial<Project> = {}): Project {
    return { name, use: {}, repeatEach: 1, dependencies: [], ...overrides };
}

export type ConfigOverrides = Partial<Omit<TestRunConfig, 'options'>> & { options?: Partial<BaseOptions> };

/** One worker, no projects, no batching, grouped by project */
export function makeConfig({ options, ...overrides }: ConfigOverrides = {}): TestRunConfig {
    return {
        workers: 1,
        projects: [],
        args: [],
        ...overrides,
        options: { batchMode: BatchMode.Off, grouping: Grouping.Project, historyWindow: 10, ...options },
    };
}

export interface EventOptions {
    testId: string;
    /** Defaults to `testId` */
    title?: string;
    /** Defaults to `[title]` */
    titlePath?: string[];
    repeatEachIndex?: number;
    retry?: number;
    retries?: number;
    ok?: boolean;
    type?: 'begin' | 'end';
    project?: string;
    /** Defaults to `passed` when ok, `failed` otherwise */
    status?: TestReportEvent['result']['status'];
}

/** An event the test result reporter writes for one result of a Playwright test; 100 ms, `end` by default */
export function makeEvent({
    testId,
    title = testId,
    titlePath = [title],
    repeatEachIndex = 0,
    retry = 0,
    retries = 0,
    ok = true,
    type = 'end',
    project = 'chrome',
    status = ok ? 'passed' : 'failed',
}: EventOptions): TestReportEvent {
    const event = {
        type,
        project,
        test: {
            testId,
            title,
            titlePath,
            repeatEachIndex,
            retries,
            ok,
            annotations: [],
            tags: [],
            timeout: 5000,
            location: { line: 5, column: 1 },
        },
        result: {
            duration: 100,
            status,
            retry,
            error: undefined,
        },
    };
    // TestReportEvent requires every TestCase and TestResult field; the reporter sends only these
    return event as unknown as TestReportEvent;
}
