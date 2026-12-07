import type { TestItem } from '../types/adapters.js';
import type { TestRunReport } from '../types/reporter.js';
import type { RecordResult } from './result-recording.js';

export interface Adapter {
    getReportData(runId: string): Promise<TestRunReport>;
    /** Loads, records and stores the test history and report row in one atomic step; see docs/architecture/adapters.md */
    recordTestResult(runId: string, test: TestItem, record: RecordResult): Promise<void>;
}
