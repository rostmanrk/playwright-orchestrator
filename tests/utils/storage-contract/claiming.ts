import { describe, expect, it } from 'vitest';
import { Grouping } from '../../../packages/core/src/types/adapters.js';
import type { TestItem } from '../../../packages/core/src/types/adapters.js';
import { ids, sorted, type Harness } from './harness.js';

export function defineClaimingContract({ defineTests, createRun, openShard }: Harness) {
    describe('creating and claiming', () => {
        it('counts the queued tests and sums their EMA', async () => {
            const { runInfo } = defineTests([
                { title: 'a', timeout: 3000 },
                { title: 'b', timeout: 2000 },
                { title: 'c', timeout: 1000 },
            ]);
            const shard = await openShard(await createRun(runInfo), 'shard');
            await shard.start();

            expect(await shard.counters()).toEqual({ remainingCount: 3, remainingTime: 6000 });
        });

        it('hands out each test once, longest EMA first', async () => {
            const { runInfo, id } = defineTests([
                { title: 'short', timeout: 1000 },
                { title: 'long', timeout: 3000 },
                { title: 'medium', timeout: 2000 },
            ]);
            const shard = await openShard(await createRun(runInfo), 'shard');
            await shard.start();

            const first = await shard.claim();
            expect(first?.testId).toBe(id('long'));
            expect(await shard.counters()).toEqual({ remainingCount: 2, remainingTime: 3000 });
            expect(ids(await shard.claimAll())).toEqual([id('medium'), id('short')]);
            expect(await shard.counters()).toEqual({ remainingCount: 0, remainingTime: 0 });
        });

        it('hands out tests with the same EMA in the order Playwright listed them', async () => {
            const { runInfo, id } = defineTests([
                { title: 'first', timeout: 1000 },
                { title: 'second', timeout: 1000 },
                { title: 'third', timeout: 1000 },
            ]);
            const shard = await openShard(await createRun(runInfo), 'shard');
            await shard.start();

            expect(ids(await shard.claimAll())).toEqual([id('first'), id('second'), id('third')]);
        });

        it('never hands one test to two shards', async () => {
            const titles = Array.from({ length: 20 }, (_, index) => `test ${index}`);
            const { runInfo, id } = defineTests(titles.map((title) => ({ title, timeout: 1000 })));
            const runId = await createRun(runInfo);
            const shards = await Promise.all([openShard(runId, 'one'), openShard(runId, 'two')]);
            await Promise.all(shards.map((shard) => shard.start()));

            const claimed = (await Promise.all(shards.map((shard) => shard.claimAll()))).flat();

            expect(sorted(ids(claimed))).toEqual(sorted(titles.map(id)));
        });

        it("hands out only the project's tests", async () => {
            const { runInfo } = defineTests([
                { title: 'a', timeout: 2000, projects: ['chrome', 'firefox'] },
                { title: 'b', timeout: 1000, projects: ['chrome', 'firefox'] },
            ]);
            const shard = await openShard(await createRun(runInfo, { grouping: Grouping.Project }), 'shard');
            await shard.start();

            const firefox: TestItem[] = [];
            for (
                let test = await shard.shardHandler.claimNextTest('firefox');
                test;
                test = await shard.shardHandler.claimNextTest('firefox')
            ) {
                firefox.push(test);
            }

            expect(firefox.map((test) => test.meta.projects)).toEqual([['firefox'], ['firefox']]);
            expect((await shard.claimAll()).map((test) => test.meta.projects)).toEqual([['chrome'], ['chrome']]);
        });
    });
}
