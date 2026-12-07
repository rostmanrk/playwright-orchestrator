import { describe, expect } from 'vitest';
import { TestStatus } from '../../../packages/core/src/types/test-info.js';
import type { TestReport } from '../../../packages/core/src/types/reporter.js';
import { CLOCK_SKEW, type Harness } from './harness.js';

export type ResultsCase = 'results-across-runs' | 'history-window' | 'report-rows' | 'report-never-passed';

export function defineResultsContract({ defineTests, createRun, openShard, contractCase }: Harness) {
    /** Runs one test in a new run each time and returns each run's report row */
    async function runRepeatedly(statuses: [TestStatus, number][], historyWindow = 10) {
        const { runInfo } = defineTests([{ title: 'a', timeout: 1000 }]);
        const rows: { row: TestReport | undefined; savedFrom: number; savedTo: number }[] = [];
        for (const [status, duration] of statuses) {
            const runId = await createRun(runInfo, { historyWindow });
            const shard = await openShard(runId, 'shard');
            await shard.start();
            const test = (await shard.claim())!;
            const savedFrom = Date.now();
            await shard.save(test, status, duration);
            const savedTo = Date.now();
            await shard.finish();
            const report = await shard.adapter.getReportData(runId);
            rows.push({ row: report.tests[0], savedFrom, savedTo });
        }
        return rows;
    }

    describe('results and report', () => {
        contractCase('results-across-runs', 'keeps EMA, fails and last success across runs', async () => {
            const [first, second] = await runRepeatedly([
                [TestStatus.Passed, 100],
                [TestStatus.Failed, 200],
            ]);
            // EMA with a window of 10: k = 2 / 11
            const k = 2 / 11;

            expect(first.row).toMatchObject({ status: TestStatus.Passed, duration: 100, fails: 0 });
            expect(first.row?.averageDuration).toBeCloseTo(100);
            expect(second.row).toMatchObject({ status: TestStatus.Failed, duration: 200, fails: 1 });
            expect(second.row?.averageDuration).toBeCloseTo(200 * k + 100 * (1 - k));
            // Some adapters take the time from the database clock, which may differ slightly from the host's
            expect(second.row?.lastSuccessfulRunTimestamp).toBeGreaterThanOrEqual(first.savedFrom - CLOCK_SKEW);
            expect(second.row?.lastSuccessfulRunTimestamp).toBeLessThanOrEqual(first.savedTo + CLOCK_SKEW);
        });

        contractCase('history-window', 'counts fails within the history window only', async () => {
            const rows = await runRepeatedly(
                [
                    [TestStatus.Failed, 100],
                    [TestStatus.Failed, 100],
                    [TestStatus.Passed, 100],
                ],
                2,
            );

            expect(rows.map(({ row }) => row?.fails)).toEqual([1, 2, 1]);
        });

        contractCase('report-rows', 'reports only tests with a saved result', async () => {
            const { runInfo, id } = defineTests([
                { title: 'saved', timeout: 3000 },
                { title: 'claimed', timeout: 2000 },
                { title: 'queued', timeout: 1000 },
            ]);
            const runId = await createRun(runInfo);
            const shard = await openShard(runId, 'shard');
            await shard.start();
            await shard.save((await shard.claim())!, TestStatus.Passed, 100);
            await shard.claim();

            const report = await shard.adapter.getReportData(runId);

            expect(report.runId).toBe(runId);
            expect(Object.keys(report.shards)).toEqual(['shard']);
            expect(report.tests.map((test) => test.title)).toEqual([id('saved')]);
        });

        contractCase('report-never-passed', 'has no last success for a test that never passed', async () => {
            const [{ row }] = await runRepeatedly([[TestStatus.Failed, 100]]);

            expect(row).toMatchObject({ status: TestStatus.Failed, fails: 1 });
            expect(row?.lastSuccessfulRunTimestamp).toBeUndefined();
        });
    });
}
