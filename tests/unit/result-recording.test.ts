import { describe, it, expect } from 'vitest';
import { EMPTY_TEST_HISTORY, recordResult } from '../../packages/core/src/adapters/result-recording.js';
import type { HistoryItem } from '../../packages/core/src/types/adapters.js';
import { TestStatus } from '../../packages/core/src/types/test-info.js';
import { makeTestItem } from '../utils/factories.js';

const test = makeTestItem('foo.spec.ts > my test', {
    order: 1,
    meta: { file: 'foo.spec.ts', position: '5:3', projects: ['chrome'], titlePath: ['my test'] },
});

const passed = (updated: number, duration = 100): HistoryItem => ({ status: TestStatus.Passed, duration, updated });
const failed = (updated: number, duration = 100): HistoryItem => ({ status: TestStatus.Failed, duration, updated });

describe('recordResult', () => {
    it('starts the EMA and history from the first result', () => {
        const item = passed(1000, 500);

        expect(recordResult(EMPTY_TEST_HISTORY, item, 10, test)).toEqual({
            ema: 500,
            history: [item],
            report: {
                file: 'foo.spec.ts',
                position: '5:3',
                projects: ['chrome'],
                status: TestStatus.Passed,
                duration: 500,
                averageDuration: 500,
                title: 'foo.spec.ts > my test',
                fails: 0,
                lastSuccessfulRunTimestamp: 1000,
            },
        });
    });

    it('moves the EMA towards the new duration with k = 2 / (window + 1)', () => {
        const { ema, report } = recordResult({ ema: 500, history: [passed(1, 500)] }, passed(2, 1000), 10, test);
        const k = 2 / 11;

        expect(ema).toBeCloseTo(1000 * k + 500 * (1 - k));
        expect(report.averageDuration).toBe(ema);
    });

    it('keeps only the newest results of the history window', () => {
        const history = [failed(1), failed(2), passed(3)];

        const recorded = recordResult({ ema: 100, history }, failed(4), 3, test);

        expect(recorded.history).toEqual([failed(2), passed(3), failed(4)]);
        expect(recorded.report.fails).toBe(2);
    });

    it('counts fails and last success within the window only', () => {
        const recorded = recordResult({ ema: 100, history: [passed(1), failed(2)] }, failed(3), 2, test);

        expect(recorded.report).toMatchObject({ status: TestStatus.Failed, fails: 2 });
        expect(recorded.report.lastSuccessfulRunTimestamp).toBeUndefined();
    });

    it('does not change the history it is given', () => {
        const history = [passed(1)];

        recordResult({ ema: 100, history }, failed(2), 1, test);

        expect(history).toEqual([passed(1)]);
    });
});
