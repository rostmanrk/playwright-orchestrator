import { injectable } from 'inversify';
import { TestItem, ResultTestParams, HistoryItem, SaveTestResultParams } from '../types/adapters.js';
import { TestReport, TestRunReport } from '../types/reporter.js';
import { TestStatus } from '../types/test-info.js';
import { buildReport, calculateEMA } from './result-recording.js';
import type { Adapter } from './adapter.js';

@injectable()
export abstract class BaseAdapter implements Adapter {
    abstract getReportData(runId: string): Promise<TestRunReport>;

    abstract getTestEma(testId: string): Promise<number>;
    abstract saveTestResult(params: SaveTestResultParams): Promise<void>;

    public async updateTestWithResults(
        status: TestStatus,
        {
            runId,
            test,
            testResult,
            config: {
                options: { historyWindow },
            },
        }: ResultTestParams,
    ): Promise<void> {
        const ema = await this.getTestEma(test.testId);
        const newEma = this.calculateEMA(testResult.duration, ema, historyWindow);
        await this.saveTestResult({
            runId,
            test,
            item: { status, duration: testResult.duration, updated: Date.now() },
            historyWindow,
            newEma,
        });
    }

    protected buildReport(test: TestItem, item: HistoryItem, newEma: number, history: HistoryItem[]): TestReport {
        return buildReport(test, item, newEma, history);
    }

    protected calculateEMA(current: number, ema: number, window: number): number {
        return calculateEMA(current, ema, window);
    }
}
