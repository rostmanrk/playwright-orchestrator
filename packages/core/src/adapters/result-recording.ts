import type { HistoryItem, TestItem } from '../types/adapters.js';
import type { TestReport } from '../types/reporter.js';
import { TestStatus } from '../types/test-info.js';

/** `history` is oldest first */
export interface TestHistory {
    ema: number;
    history: HistoryItem[];
}

export interface RecordedResult extends TestHistory {
    report: TestReport;
}

export type RecordResult = (testHistory: TestHistory) => RecordedResult;

export const EMPTY_TEST_HISTORY: TestHistory = { ema: 0, history: [] };

export function recordResult(
    { ema, history }: TestHistory,
    item: HistoryItem,
    historyWindow: number,
    test: TestItem,
): RecordedResult {
    const newEma = calculateEMA(item.duration, ema, historyWindow);
    const appended = [...history, item];
    const newHistory = appended.slice(Math.max(0, appended.length - historyWindow));
    return { ema: newEma, history: newHistory, report: buildReport(test, item, newEma, newHistory) };
}

export function calculateEMA(current: number, ema: number, window: number): number {
    if (ema === 0) return current;
    const k = 2 / (window + 1);
    return current * k + ema * (1 - k);
}

export function buildReport(test: TestItem, item: HistoryItem, newEma: number, history: HistoryItem[]): TestReport {
    return {
        file: test.meta.file,
        position: test.meta.position,
        projects: test.meta.projects,
        status: item.status,
        duration: item.duration,
        averageDuration: newEma,
        title: test.testId,
        fails: history.filter((h) => h.status === TestStatus.Failed).length,
        lastSuccessfulRunTimestamp: history.findLast((h) => h.status === TestStatus.Passed)?.updated,
    };
}
