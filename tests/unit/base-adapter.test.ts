import { describe, it, expect, vi } from 'vitest';
import { BaseAdapter } from '../../packages/core/src/adapters/base-adapter.js';
import type { TestItem, HistoryItem } from '../../packages/core/src/types/adapters.js';
import { TestStatus } from '../../packages/core/src/types/test-info.js';
import { makeTestItem } from '../utils/factories.js';

class TestableAdapter extends BaseAdapter {
    getReportData = vi.fn();
    getTestEma = vi.fn();
    saveTestResult = vi.fn();

    ema(current: number, previous: number, window: number): number {
        return this.calculateEMA(current, previous, window);
    }

    report(test: TestItem, item: HistoryItem, newEma: number, history: HistoryItem[]) {
        return this.buildReport(test, item, newEma, history);
    }
}

const adapter = new TestableAdapter();

const testItem = makeTestItem('foo.spec.ts > my test', {
    order: 1,
    meta: { file: 'foo.spec.ts', position: '5:3', projects: ['chrome'], titlePath: ['my test'] },
});

describe('BaseAdapter.calculateEMA', () => {
    it.each([
        { name: 'bootstrap: returns current when ema is 0', current: 500, previous: 0, window: 10, expected: 500 },
        { name: 'window=1 (k=1) always returns current', current: 300, previous: 999, window: 1, expected: 300 },
    ])('$name', ({ current, previous, window, expected }) => {
        expect(adapter.ema(current, previous, window)).toBe(expected);
    });

    const smoothing = 2 / 11;

    it.each([
        {
            name: 'correct weighted average: window=10, k=2/11',
            current: 1000,
            previous: 500,
            window: 10,
            expected: 1000 * smoothing + 500 * (1 - smoothing),
        },
        { name: 'stable: current === ema stays the same', current: 500, previous: 500, window: 10, expected: 500 },
    ])('$name', ({ current, previous, window, expected }) => {
        expect(adapter.ema(current, previous, window)).toBeCloseTo(expected);
    });
});

describe('BaseAdapter.buildReport', () => {
    it('maps all fields correctly', () => {
        const item: HistoryItem = { status: TestStatus.Passed, duration: 1200, updated: 1000 };

        expect(adapter.report(testItem, item, 1100, [item])).toMatchObject({
            file: 'foo.spec.ts',
            position: '5:3',
            projects: ['chrome'],
            status: TestStatus.Passed,
            duration: 1200,
            averageDuration: 1100,
            title: 'foo.spec.ts > my test', // title is test.testId
        });
    });

    it('counts only failed history items', () => {
        const item: HistoryItem = { status: TestStatus.Failed, duration: 100, updated: 3000 };
        const history: HistoryItem[] = [
            { status: TestStatus.Failed, duration: 100, updated: 1000 },
            { status: TestStatus.Passed, duration: 100, updated: 2000 },
            { status: TestStatus.Failed, duration: 100, updated: 3000 },
        ];
        expect(adapter.report(testItem, item, 0, history).fails).toBe(2);
    });

    it('lastSuccessfulRunTimestamp is the last passing item updated', () => {
        const item: HistoryItem = { status: TestStatus.Failed, duration: 100, updated: 3000 };
        const history: HistoryItem[] = [
            { status: TestStatus.Passed, duration: 100, updated: 1000 },
            { status: TestStatus.Passed, duration: 100, updated: 2000 },
            { status: TestStatus.Failed, duration: 100, updated: 3000 },
        ];
        expect(adapter.report(testItem, item, 0, history).lastSuccessfulRunTimestamp).toBe(2000);
    });

    it('lastSuccessfulRunTimestamp is undefined when no passing runs', () => {
        const item: HistoryItem = { status: TestStatus.Failed, duration: 100, updated: 1000 };
        const history: HistoryItem[] = [{ status: TestStatus.Failed, duration: 100, updated: 1000 }];
        expect(adapter.report(testItem, item, 0, history).lastSuccessfulRunTimestamp).toBeUndefined();
    });
});
