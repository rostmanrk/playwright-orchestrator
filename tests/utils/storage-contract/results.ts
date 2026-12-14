import { describe, expect, it } from 'vitest';
import { TestStatus } from '../../../packages/core/src/types/test-info.js';
import type { TestReport } from '../../../packages/core/src/types/reporter.js';
import { TIMESTAMP_PRECISION, type Harness } from './harness.js';

export function defineResultsContract({ defineTests, createRun, openShard }: Harness) {
    /** Runs one test in a new run each time and returns each run's report row */
    async function runRepeatedly(
        statuses: [TestStatus, number][],
        historyWindow = 10,
        runInfo = defineTests([{ title: 'a', timeout: 1000 }]).runInfo,
    ) {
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
            const report = await shard.reportReader.getReportData(runId);
            rows.push({ row: report.tests[0], savedFrom, savedTo });
        }
        return rows;
    }

    describe('results and report', () => {
        it('keeps EMA, fails and last success across runs', async () => {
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
            expect(second.row?.lastSuccessfulRunTimestamp).toBeGreaterThanOrEqual(
                first.savedFrom - TIMESTAMP_PRECISION,
            );
            expect(second.row?.lastSuccessfulRunTimestamp).toBeLessThanOrEqual(first.savedTo + TIMESTAMP_PRECISION);
        });

        it('keeps both results when two runs create and save the same new test at once', async () => {
            const { runInfo } = defineTests([{ title: 'a', timeout: 1000 }]);
            const shards = await Promise.all(
                ['one', 'two'].map(async (shardId) => {
                    const shard = await openShard(await createRun(runInfo), shardId);
                    await shard.start();
                    return { shard, test: (await shard.claim())! };
                }),
            );

            await Promise.all(shards.map(({ shard, test }) => shard.save(test, TestStatus.Failed, 100)));
            const [{ row }] = await runRepeatedly([[TestStatus.Passed, 100]], 10, runInfo);

            expect(row?.fails).toBe(2);
        });

        it('counts fails within the history window only', async () => {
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

        it('reports only tests with a saved result', async () => {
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

            const report = await shard.reportReader.getReportData(runId);

            expect(report.runId).toBe(runId);
            expect(Object.keys(report.shards)).toEqual(['shard']);
            expect(report.tests.map((test) => test.title)).toEqual([id('saved')]);
        });

        it('has no last success for a test that never passed', async () => {
            const [{ row }] = await runRepeatedly([[TestStatus.Failed, 100]]);

            expect(row).toMatchObject({ status: TestStatus.Failed, fails: 1 });
            expect(row?.lastSuccessfulRunTimestamp).toBeUndefined();
        });
    });
}
