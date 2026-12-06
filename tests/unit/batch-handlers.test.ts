import { describe, it, expect, vi } from 'vitest';
import { CountBatchHandler } from '../../packages/core/src/batch/count-batch-handler.js';
import { TimeBatchHandler } from '../../packages/core/src/batch/time-batch-handler.js';
import { BaseBatchHandler } from '../../packages/core/src/batch/base-batch-handler.js';
import { AutoBatchHandler } from '../../packages/core/src/batch/auto-batch-handler.js';
import type { TestRunConfig } from '../../packages/core/src/types/adapters.js';
import { Grouping, BatchMode } from '../../packages/core/src/types/adapters.js';
import { makeConfig, makeTestItem } from '../utils/factories.js';

/** A config with batchTarget 3 unless the options say otherwise */
function makeBatchConfig(options: Partial<TestRunConfig['options']> = {}): TestRunConfig {
    return makeConfig({ options: { batchTarget: 3, ...options } });
}

/** A handler whose shard handler is a mock that returns no tests unless a test says otherwise */
function setup<Handler extends BaseBatchHandler>(HandlerClass: new () => Handler) {
    const handler = new HandlerClass();
    const shardHandler = {
        startShard: vi.fn(),
        finishShard: vi.fn(),
        getNextTest: vi.fn().mockResolvedValue(undefined),
        getNextTestByProject: vi.fn().mockResolvedValue(undefined),
        getRemainingCounters: vi.fn(),
    };
    (handler as unknown as { shardHandler: typeof shardHandler }).shardHandler = shardHandler;
    return { handler, shardHandler };
}

describe('BaseBatchHandler.getNextTest routing', () => {
    it('Grouping.Test always calls getNextTest regardless of project arg', async () => {
        const { handler, shardHandler } = setup(BaseBatchHandler);
        await handler.getNextTest(makeBatchConfig({ grouping: Grouping.Test }), 'chrome');
        expect(shardHandler.getNextTest).toHaveBeenCalledWith(makeBatchConfig({ grouping: Grouping.Test }));
        expect(shardHandler.getNextTestByProject).not.toHaveBeenCalled();
    });

    it('Grouping.Project with project calls getNextTestByProject', async () => {
        const { handler, shardHandler } = setup(BaseBatchHandler);
        await handler.getNextTest(makeBatchConfig({ grouping: Grouping.Project }), 'chrome');
        expect(shardHandler.getNextTestByProject).toHaveBeenCalledWith('chrome');
        expect(shardHandler.getNextTest).not.toHaveBeenCalled();
    });

    it('Grouping.Project without project falls back to getNextTest', async () => {
        const { handler, shardHandler } = setup(BaseBatchHandler);
        await handler.getNextTest(makeBatchConfig({ grouping: Grouping.Project }), undefined);
        expect(shardHandler.getNextTest).toHaveBeenCalledWith(makeBatchConfig({ grouping: Grouping.Project }));
        expect(shardHandler.getNextTestByProject).not.toHaveBeenCalled();
    });
});

describe('CountBatchHandler.getNextBatch', () => {
    it('returns exactly batchTarget tests when queue is large enough', async () => {
        const { handler, shardHandler } = setup(CountBatchHandler);
        // Project grouping: first call uses getNextTest (no prior project),
        // subsequent calls use getNextTestByProject with previous test's project.
        shardHandler.getNextTest.mockResolvedValueOnce(makeTestItem('a'));
        shardHandler.getNextTestByProject
            .mockResolvedValueOnce(makeTestItem('b'))
            .mockResolvedValueOnce(makeTestItem('c'));

        const result = await handler.getNextBatch(makeBatchConfig({ batchTarget: 3 }));
        expect(result).toHaveLength(3);
        expect(result!.map((test) => test.testId)).toEqual(['a', 'b', 'c']);
    });

    it('first call always uses getNextTest; subsequent use getNextTestByProject', async () => {
        const { handler, shardHandler } = setup(CountBatchHandler);
        shardHandler.getNextTest.mockResolvedValueOnce(makeTestItem('a', { meta: { projects: ['chrome'] } }));
        shardHandler.getNextTestByProject.mockResolvedValueOnce(makeTestItem('b'));

        await handler.getNextBatch(makeBatchConfig({ batchTarget: 2 }));

        expect(shardHandler.getNextTest).toHaveBeenCalledTimes(1);
        expect(shardHandler.getNextTestByProject).toHaveBeenCalledWith('chrome');
    });

    it('returns fewer tests when queue is exhausted before batchTarget', async () => {
        const { handler, shardHandler } = setup(CountBatchHandler);
        shardHandler.getNextTest.mockResolvedValueOnce(makeTestItem('a'));
        shardHandler.getNextTestByProject.mockResolvedValueOnce(undefined);

        const result = await handler.getNextBatch(makeBatchConfig({ batchTarget: 5 }));
        expect(result).toHaveLength(1);
    });

    it('returns undefined when queue is empty', async () => {
        const { handler, shardHandler } = setup(CountBatchHandler);
        shardHandler.getNextTest.mockResolvedValueOnce(undefined);

        const result = await handler.getNextBatch(makeBatchConfig({ batchTarget: 3 }));
        expect(result).toBeUndefined();
    });

    it('uses Grouping.Test: only calls getNextTest (never getNextTestByProject)', async () => {
        const { handler, shardHandler } = setup(CountBatchHandler);
        shardHandler.getNextTest
            .mockResolvedValueOnce(makeTestItem('a'))
            .mockResolvedValueOnce(makeTestItem('b'))
            .mockResolvedValueOnce(undefined);

        await handler.getNextBatch(makeBatchConfig({ batchTarget: 5, grouping: Grouping.Test }));
        expect(shardHandler.getNextTestByProject).not.toHaveBeenCalled();
    });
});

describe('TimeBatchHandler.getNextBatch', () => {
    // Uses Grouping.Test so all fetches go through getNextTest only.
    function makeTimeConfig(batchTarget: number): TestRunConfig {
        return makeBatchConfig({ batchTarget, grouping: Grouping.Test });
    }

    it('stops after budget exhausted by previous test ema', async () => {
        const { handler, shardHandler } = setup(TimeBatchHandler);
        // batchTarget=10s → budget=10000, threshold=1000
        // iter1: cond 11000>0 ✓, fetch 3s, budget=7000
        // iter2: cond 8000>3000 ✓, fetch 4s, budget=3000
        // iter3: cond 4000>4000 ✗ (strict >), stop — 2s test never fetched
        shardHandler.getNextTest
            .mockResolvedValueOnce(makeTestItem('a', { ema: 3000 }))
            .mockResolvedValueOnce(makeTestItem('b', { ema: 4000 }));

        const result = await handler.getNextBatch(makeTimeConfig(10));
        expect(result!.map((test) => test.testId)).toEqual(['a', 'b']);
        expect(shardHandler.getNextTest).toHaveBeenCalledTimes(2);
    });

    it('first test always taken regardless of ema (condition starts at prev=undefined→0)', async () => {
        const { handler, shardHandler } = setup(TimeBatchHandler);
        // budget=10000, threshold=1000; iter1: cond 11000>0 ✓, fetch 9s, budget=1000
        // iter2: cond 2000>9000 ✗, stop
        shardHandler.getNextTest.mockResolvedValueOnce(makeTestItem('a', { ema: 9000 }));

        const result = await handler.getNextBatch(makeTimeConfig(10));
        expect(result!.map((test) => test.testId)).toEqual(['a']);
    });

    it('zero-ema tests: all taken until queue empty (budget never decreases)', async () => {
        const { handler, shardHandler } = setup(TimeBatchHandler);
        shardHandler.getNextTest
            .mockResolvedValueOnce(makeTestItem('a', { ema: 0 }))
            .mockResolvedValueOnce(makeTestItem('b', { ema: 0 }))
            .mockResolvedValueOnce(makeTestItem('c', { ema: 0 }))
            .mockResolvedValueOnce(undefined);

        const result = await handler.getNextBatch(makeTimeConfig(10));
        expect(result!).toHaveLength(3);
    });

    it('returns undefined when queue is empty from the start', async () => {
        const { handler, shardHandler } = setup(TimeBatchHandler);
        shardHandler.getNextTest.mockResolvedValueOnce(undefined);

        const result = await handler.getNextBatch(makeTimeConfig(10));
        expect(result).toBeUndefined();
    });
});

describe('AutoBatchHandler.getNextBatch', () => {
    function makeAutoConfig(): TestRunConfig {
        return makeBatchConfig({ batchMode: BatchMode.Auto, grouping: Grouping.Test });
    }

    it('always takes at least one test even if counters start at 0', async () => {
        const { handler, shardHandler } = setup(AutoBatchHandler);
        shardHandler.getNextTest.mockResolvedValueOnce(makeTestItem('a', { ema: 5000 }));
        shardHandler.getRemainingCounters.mockResolvedValue({ remainingCount: 0, remainingTime: 0 });

        const result = await handler.getNextBatch(makeAutoConfig());
        expect(result).toHaveLength(1);
    });

    it('stops at count cap ceil(sqrt(N))', async () => {
        const { handler, shardHandler } = setup(AutoBatchHandler);
        // Counters are read once, before the batch: N=5, T=41000.
        // After a: N=4, T=40000, cap=2, budget=40000/2=20000, accumulated=1000 → take b.
        // After b: N=3, T=39000, cap=ceil(sqrt(3))=2, budget≈22517 → stop by cap (budget not reached).
        shardHandler.getRemainingCounters.mockResolvedValue({ remainingCount: 5, remainingTime: 41000 });
        shardHandler.getNextTest
            .mockResolvedValueOnce(makeTestItem('a', { ema: 1000 }))
            .mockResolvedValueOnce(makeTestItem('b', { ema: 1000 }))
            .mockResolvedValueOnce(makeTestItem('c', { ema: 1000 }));

        const result = await handler.getNextBatch(makeAutoConfig());
        expect(result!.map((test) => test.testId)).toEqual(['a', 'b']);
    });

    it('stops at duration budget T/sqrt(N)', async () => {
        const { handler, shardHandler } = setup(AutoBatchHandler);
        // Counters are read once, before the batch: N=17, T=19000.
        // After a (ema=3000): N=16, T=16000, cap=4, budget=16000/4=4000, accumulated=3000 → take b.
        // After b (ema=2000): N=15, T=14000, cap=4, budget≈3615, accumulated=5000 → stop by budget.
        shardHandler.getRemainingCounters.mockResolvedValue({ remainingCount: 17, remainingTime: 19000 });
        shardHandler.getNextTest
            .mockResolvedValueOnce(makeTestItem('a', { ema: 3000 }))
            .mockResolvedValueOnce(makeTestItem('b', { ema: 2000 }))
            .mockResolvedValueOnce(makeTestItem('c', { ema: 2000 }));

        const result = await handler.getNextBatch(makeAutoConfig());
        expect(result!.map((test) => test.testId)).toEqual(['a', 'b']);
    });

    it('returns undefined when queue is empty from the start', async () => {
        const { handler, shardHandler } = setup(AutoBatchHandler);
        shardHandler.getNextTest.mockResolvedValueOnce(undefined);

        const result = await handler.getNextBatch(makeAutoConfig());
        expect(result).toBeUndefined();
    });

    it('reads the counters once per batch', async () => {
        const { handler, shardHandler } = setup(AutoBatchHandler);
        // N=16: cap=4 and the budget is never reached, so the batch ends when the queue is empty
        shardHandler.getRemainingCounters.mockResolvedValue({ remainingCount: 16, remainingTime: 160000 });
        shardHandler.getNextTest
            .mockResolvedValueOnce(makeTestItem('a', { ema: 1000 }))
            .mockResolvedValueOnce(makeTestItem('b', { ema: 1000 }))
            .mockResolvedValueOnce(makeTestItem('c', { ema: 1000 }))
            .mockResolvedValueOnce(undefined);

        const result = await handler.getNextBatch(makeAutoConfig());
        expect(result!.map((test) => test.testId)).toEqual(['a', 'b', 'c']);
        expect(shardHandler.getRemainingCounters).toHaveBeenCalledTimes(1);
    });

    it('uses project affinity: subsequent calls use first test project', async () => {
        const { handler, shardHandler } = setup(AutoBatchHandler);
        const config = makeBatchConfig({ batchMode: BatchMode.Auto, grouping: Grouping.Project });
        // remainingCount=4: cap=2, budget=40000/2=20000 > accumulated=5000 → tries for test2
        shardHandler.getRemainingCounters.mockResolvedValue({ remainingCount: 4, remainingTime: 40000 });
        shardHandler.getNextTest.mockResolvedValueOnce(
            makeTestItem('a', { ema: 5000, meta: { projects: ['chrome'] } }),
        );
        shardHandler.getNextTestByProject.mockResolvedValueOnce(undefined);

        await handler.getNextBatch(config);
        expect(shardHandler.getNextTest).toHaveBeenCalledTimes(1);
        expect(shardHandler.getNextTestByProject).toHaveBeenCalledWith('chrome');
    });
});
