import { TestStatus } from '../types/test-info.js';
import type { ResultTestParams, TestItem } from '../types/adapters.js';
import type { TestRunReport } from '../types/reporter.js';
import type { RecordResult } from './result-recording.js';

export interface Adapter {
    getReportData(runId: string): Promise<TestRunReport>;
    updateTestWithResults?(status: TestStatus, resultParams: ResultTestParams): Promise<void>;
    /** Loads, records and stores the test history and report row in one atomic step; see docs/architecture/adapters.md */
    recordTestResult?(runId: string, test: TestItem, record: RecordResult): Promise<void>;
}
