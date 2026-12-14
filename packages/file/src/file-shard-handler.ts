import { injectable, inject } from 'inversify';
import type { RecordResult, ShardHandler, TestRunContext } from '@playwright-orchestrator/core';
import {
    EMPTY_TEST_HISTORY,
    getAliveUntil,
    getDeadShardIds,
    RunStatus,
    SYMBOLS,
    TestStatus,
} from '@playwright-orchestrator/core';
import type { TestItem, TestRunConfig } from '@playwright-orchestrator/core';
import { FileStore, type RunFiles } from './file-store.js';
import { FILE_STORE } from './symbols.js';

@injectable()
export class FileShardHandler implements ShardHandler {
    constructor(
        @inject(FILE_STORE) private readonly store: FileStore,
        @inject(SYMBOLS.RunContext) private readonly runContext: TestRunContext,
    ) {}

    async startShard(): Promise<TestRunConfig> {
        const { runId, shardId } = this.runContext;
        return this.store.withRunFiles(runId, ['queue', 'config', 'results'], async (files) => {
            const testRun = await files.read('config');
            // Read before this shard's aliveUntil is refreshed below
            const deadShardIds = getDeadShardIds(testRun.shards, shardId);
            testRun.shards[shardId] ??= { shardId, started: Date.now() };
            testRun.shards[shardId].aliveUntil = getAliveUntil(this.runContext.heartbeatTimeout);
            if (testRun.status === RunStatus.Created || testRun.status === RunStatus.Finished) {
                testRun.status = testRun.status === RunStatus.Created ? RunStatus.Run : RunStatus.RepeatRun;
                testRun.updated = Date.now();
                if (testRun.status === RunStatus.RepeatRun) {
                    const queue = await this.buildRepeatQueue(files, deadShardIds);
                    testRun.config.remainingCount = queue.length;
                    testRun.config.remainingTime = queue.reduce((sum, t) => sum + t.ema, 0);
                }
            }
            await files.write('config', testRun);
            return testRun.config;
        });
    }

    /** Re-queues failed, never-claimed and abandoned tests */
    private async buildRepeatQueue(files: RunFiles<'queue' | 'results'>, deadShardIds: string[]): Promise<TestItem[]> {
        const results = await files.read('results');
        const failed: TestItem[] = results
            .filter((r) => r.report.status === TestStatus.Failed)
            .map(({ testId, order, timeout, ema, meta }) => ({ testId, order, timeout, ema, meta }));
        const rest = results.filter((r) => r.report.status !== TestStatus.Failed);
        // Keep tests the previous run never claimed, e.g. after it was interrupted
        const unclaimed = await files.read('queue');
        // A crash between claim and queue write can leave a test both claimed and queued/with a result
        const handledIds = new Set([...unclaimed, ...results].map((test) => test.testId));
        const abandoned = (await this.takeAbandonedTests(files, deadShardIds)).filter(
            (test) => !handledIds.has(test.testId),
        );
        // Tests are popped from the end, so keep the queue sorted by descending order
        const queue = [...unclaimed, ...failed, ...abandoned].sort((a, b) => b.order - a.order);
        await files.write('queue', queue);
        await files.write('results', rest);
        return queue;
    }

    /** Removes and returns the tests that were claimed but never got a result because their shard died */
    private async takeAbandonedTests(files: RunFiles<'queue'>, deadShardIds: string[]): Promise<TestItem[]> {
        const claimed = await files.read('claimed');
        const dead = new Set(deadShardIds);
        const abandoned: TestItem[] = [];
        for (const [testId, test] of Object.entries(claimed)) {
            if (!test.meta.shardId || !dead.has(test.meta.shardId)) continue;
            abandoned.push(test);
            delete claimed[testId];
        }
        await files.write('claimed', claimed);
        return abandoned;
    }

    async finishShard(): Promise<void> {
        const { runId, shardId } = this.runContext;
        await this.store.withRunFiles(runId, ['config'], async (files) => {
            const testRun = await files.read('config');
            testRun.status = RunStatus.Finished;
            testRun.updated = Date.now();
            if (testRun.shards[shardId]) {
                testRun.shards[shardId].finished ??= Date.now();
            }
            await files.write('config', testRun);
        });
    }

    async claimNextTest(project?: string): Promise<TestItem | undefined> {
        const { runId, shardId } = this.runContext;
        return this.store.withRunFiles(runId, ['queue', 'config'], async (files) => {
            const tests = await files.read('queue');
            const index = project ? tests.findLastIndex((t) => t.meta.projects.includes(project)) : tests.length - 1;
            if (index === -1) return undefined;
            const [test] = tests.splice(index, 1);
            // Recorded before the queue is written, so a crash in between can only leave a test in both
            const claimed = await files.read('claimed');
            claimed[test.testId] = { ...test, meta: { ...test.meta, shardId } };
            await files.write('claimed', claimed);
            await files.write('queue', tests);
            const testRun = await files.read('config');
            testRun.config.remainingCount = (testRun.config.remainingCount ?? 1) - 1;
            testRun.config.remainingTime = (testRun.config.remainingTime ?? 0) - test.ema;
            await files.write('config', testRun);
            return test;
        });
    }

    async heartbeat(): Promise<void> {
        const { runId, shardId, heartbeatTimeout } = this.runContext;
        await this.store.withRunFiles(runId, ['config'], async (files) => {
            const testRun = await files.read('config');
            const shard = testRun.shards[shardId];
            if (!shard) return;
            shard.aliveUntil = getAliveUntil(heartbeatTimeout);
            await files.write('config', testRun);
        });
    }

    async getRemainingCounters(): Promise<{ remainingCount: number; remainingTime: number }> {
        return this.store.withRunFiles(this.runContext.runId, ['config'], async (files) => {
            const { config } = await files.read('config');
            return {
                remainingCount: Math.max(0, config.remainingCount ?? 0),
                remainingTime: Math.max(0, config.remainingTime ?? 0),
            };
        });
    }

    async recordTestResult(test: TestItem, record: RecordResult): Promise<void> {
        const { runId } = this.runContext;
        const { report } = await this.store.withHistory(async (history) => {
            const histories = await history.read();
            const stored = histories[test.testId] ?? { ...EMPTY_TEST_HISTORY, created: Date.now() };
            const recorded = record(stored);
            histories[test.testId] = { created: stored.created, ema: recorded.ema, history: recorded.history };
            await history.write(histories);
            return recorded;
        });
        await this.store.withRunFiles(runId, ['results'], async (files) => {
            const results = await files.read('results');
            const otherResults = results.filter((result) => result.testId !== test.testId);
            otherResults.push({ ...test, report });
            await files.write('results', otherResults);
        });
        // A separate step: the queue lock cannot be taken while holding the results lock
        await this.store.withRunFiles(runId, ['queue'], async (files) => {
            const claimed = await files.read('claimed');
            delete claimed[test.testId];
            await files.write('claimed', claimed);
        });
    }
}
