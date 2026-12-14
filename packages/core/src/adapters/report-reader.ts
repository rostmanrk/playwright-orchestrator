import type { TestRunReport } from '../types/reporter.js';

/** Storage for the `create-report` command */
export interface ReportReader {
    getReportData(runId: string): Promise<TestRunReport>;
}
