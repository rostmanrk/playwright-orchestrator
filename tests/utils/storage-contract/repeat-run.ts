import { describe, expect, it } from 'vitest';
import type { TestItem } from '../../../packages/core/src/types/adapters.js';
import { TestStatus } from '../../../packages/core/src/types/test-info.js';
import { ids, sorted, type Harness } from './harness.js';

export function defineRepeatRunContract({ defineTests, createRun, openShard }: Harness) {
    /** Five tests with EMAs a to e of 5s to 1s, run by a shard that saves the results given by title */
    async function runFirstPass(results: [title: string, status: TestStatus][], shardId = 'first') {
        const { runInfo, id } = defineTests(
            ['a', 'b', 'c', 'd', 'e'].map((title, index) => ({ title, timeout: (5 - index) * 1000 })),
        );
        const runId = await createRun(runInfo);
        const shard = await openShard(runId, shardId);
        await shard.start();
        const claimed = new Map<string, TestItem>();
        for (let index = 0; index < results.length; index++) {
            const test = (await shard.claim())!;
            claimed.set(test.testId, test);
        }
        for (const [title, status] of results) {
            await shard.save(claimed.get(id(title))!, status, 100);
        }
        await shard.finish();
        return { runId, id };
    }

    /** Two tests a and b; `leaveBehind` claims a, then another shard passes b and finishes */
    async function runWithClaimLeftBehind(leaveBehind: (runId: string) => Promise<unknown>) {
        const { runInfo, id } = defineTests([
            { title: 'a', timeout: 2000 },
            { title: 'b', timeout: 1000 },
        ]);
        const runId = await createRun(runInfo);
        await leaveBehind(runId);
        const other = await openShard(runId, 'other');
        await other.start();
        for (const test of await other.claimAll()) await other.save(test, TestStatus.Passed, 100);
        await other.finish();
        return { runId, id };
    }

    describe('repeat run', () => {
        it('queues failed tests and tests never claimed, not passed ones', async () => {
            const { runId, id } = await runFirstPass([
                ['a', TestStatus.Failed],
                ['b', TestStatus.Passed],
                ['c', TestStatus.Failed],
            ]);

            const repeat = await openShard(runId, 'repeat');
            await repeat.start();

            expect(await repeat.counters()).toEqual({ remainingCount: 4, remainingTime: 11_000 });
            expect(sorted(ids(await repeat.claimAll()))).toEqual(sorted(['a', 'c', 'd', 'e'].map(id)));
        });

        it('hands out queued tests longest EMA first', async () => {
            // Results saved in the opposite order to the queue
            const { runId, id } = await runFirstPass([
                ['c', TestStatus.Failed],
                ['b', TestStatus.Passed],
                ['a', TestStatus.Failed],
            ]);

            const repeat = await openShard(runId, 'repeat');
            await repeat.start();

            expect(ids(await repeat.claimAll())).toEqual(['a', 'c', 'd', 'e'].map(id));
        });

        it('keeps the order of the run for tests with the same EMA', async () => {
            const { runInfo } = defineTests(['a', 'b', 'c', 'd', 'e'].map((title) => ({ title, timeout: 1000 })));
            const runId = await createRun(runInfo);
            const first = await openShard(runId, 'first');
            await first.start();
            const claimed = await first.claimAll();
            // Results saved in the opposite order to the queue
            for (const test of [...claimed].reverse()) await first.save(test, TestStatus.Failed, 100);
            await first.finish();

            const repeat = await openShard(runId, 'repeat');
            await repeat.start();

            expect(ids(await repeat.claimAll())).toEqual(ids(claimed));
        });

        it('queues a test that failed after another shard finished', async () => {
            const { runInfo, id } = defineTests([
                { title: 'a', timeout: 2000 },
                { title: 'b', timeout: 1000 },
            ]);
            const runId = await createRun(runInfo);
            const slow = await openShard(runId, 'slow');
            await slow.start();
            const slowTest = (await slow.claim())!;
            const fast = await openShard(runId, 'fast');
            await fast.start();
            for (const test of await fast.claimAll()) await fast.save(test, TestStatus.Passed, 100);
            await fast.finish();
            await slow.save(slowTest, TestStatus.Failed, 100);

            const repeat = await openShard(runId, 'repeat');
            await repeat.start();

            expect(ids(await repeat.claimAll())).toEqual([id('a')]);
        });

        it('queues each test once when shards start together', async () => {
            const titles = ['a', 'b', 'c', 'd', 'e'];
            const { runId, id } = await runFirstPass(titles.map((title) => [title, TestStatus.Failed]));

            const shards = await Promise.all(['one', 'two', 'three'].map((shardId) => openShard(runId, shardId)));
            await Promise.all(shards.map((shard) => shard.start()));
            const claimed = (await Promise.all(shards.map((shard) => shard.claimAll()))).flat();

            expect(sorted(ids(claimed))).toEqual(sorted(titles.map(id)));
        });

        it('starts another repeat run after a shard id finishes again', async () => {
            // CI retries a job with the same --shard-id
            const { runId, id } = await runFirstPass(
                [
                    ['a', TestStatus.Failed],
                    ['b', TestStatus.Passed],
                    ['c', TestStatus.Passed],
                    ['d', TestStatus.Passed],
                    ['e', TestStatus.Passed],
                ],
                'ci',
            );
            const retry = await openShard(runId, 'ci');
            await retry.start();
            const [failedAgain] = await retry.claimAll();
            await retry.save(failedAgain, TestStatus.Failed, 100);
            await retry.finish();

            const secondRetry = await openShard(runId, 'ci');
            await secondRetry.start();

            expect(ids(await secondRetry.claimAll())).toEqual([id('a')]);
        });

        it('queues tests claimed by a shard that stopped its heartbeat', async () => {
            const { runId, id } = await runWithClaimLeftBehind(async (runId) => {
                const killed = await openShard(runId, 'killed', { heartbeatTimeout: 1 });
                await killed.start();
                await killed.claim();
            });

            const repeat = await openShard(runId, 'repeat');
            await repeat.start();

            expect(ids(await repeat.claimAll())).toEqual([id('a')]);
        });

        it('does not queue a saved test after its shard stopped its heartbeat', async () => {
            const { runId } = await runWithClaimLeftBehind(async (runId) => {
                const killed = await openShard(runId, 'killed', { heartbeatTimeout: 1 });
                await killed.start();
                await killed.save((await killed.claim())!, TestStatus.Passed, 100);
            });

            const repeat = await openShard(runId, 'repeat');
            await repeat.start();

            expect(await repeat.claimAll()).toEqual([]);
        });

        it('queues tests claimed by an earlier process with the same shard id', async () => {
            const { runId, id } = await runWithClaimLeftBehind(async (runId) => {
                const crashed = await openShard(runId, 'ci');
                await crashed.start();
                await crashed.claim();
            });

            const retry = await openShard(runId, 'ci');
            await retry.start();

            expect(ids(await retry.claimAll())).toEqual([id('a')]);
        });

        it('keeps tests claimed by a shard that is still alive', async () => {
            const { runId } = await runWithClaimLeftBehind(async (runId) => {
                const slow = await openShard(runId, 'slow');
                await slow.start();
                await slow.claim();
                await slow.shardHandler.heartbeat();
            });

            const repeat = await openShard(runId, 'repeat');
            await repeat.start();

            expect(await repeat.claimAll()).toEqual([]);
        });
    });
}
