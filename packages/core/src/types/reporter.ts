import type { TestCase, TestResult } from '@playwright/test/reporter';
import type { TestStatus } from './test-info.js';
import { TestRun, TestRunConfig } from './adapters.js';

export interface TestReport {
    file: string;
    position: string;
    projects: string[];
    status: TestStatus;
    duration: number;
    averageDuration: number;
    title: string;
    fails: number;
    lastSuccessfulRunTimestamp?: number;
}

export interface TestRunReport {
    runId: string;
    config: TestRunConfig;
    shards: TestRun['shards'];
    tests: TestReport[];
}

export interface BaseTestResult {
    duration: number;
}

export interface TestInfoResult extends BaseTestResult {
    ok: boolean;
    error: TestResult['error'];
    retry: number;
    repeatEachIndex: number;
    status: TestResult['status'];
    project: string;
    /** Identifies the run of a single Playwright test within the batch: entry test ID, project, repeat and title path. */
    childId: string;
}

export type TestReportResultMap = Record<string, { case: TestCase; result: TestResult }[]>;

export const TestCaseKeys = [
    'annotations',
    'repeatEachIndex',
    'title',
    'retries',
    'tags',
    'timeout',
] as const satisfies readonly (keyof TestCase)[];
export const TestResultKeys = ['status', 'error', 'duration', 'retry'] as const satisfies readonly (keyof TestResult)[];
export const TestLocationKeys = ['line', 'column'] as const satisfies readonly (keyof TestCase['location'])[];

export interface TestReportEvent {
    type: 'begin' | 'end' | 'stepBegin';
    project: string;
    test: Pick<TestCase, (typeof TestCaseKeys)[number]> & {
        location: Pick<TestCase['location'], (typeof TestLocationKeys)[number]>;
        testId: string;
        /** Describe titles followed by the test title */
        titlePath: string[];
        ok: boolean;
    };
    result: Pick<TestResult, (typeof TestResultKeys)[number]>;
}
