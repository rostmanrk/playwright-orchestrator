import { describe, it, expect, vi } from 'vitest';
import { runBatches } from '../../packages/core/src/runner/batch-loop.js';
import type { TestItem } from '../../packages/core/src/types/adapters.js';
import { deferred, type Deferred } from '../utils/deferred.js';
import { makeTestItem } from '../utils/factories.js';

/** A batch of one test */
function makeBatch(testId: string): TestItem[] {
    return [makeTestItem(testId)];
}

/** Each entry is what one claimNextBatch call returns, or throws when it is an Error. */
function makeBatchLoop(batches: (TestItem[] | Error)[], workers: number) {
    const queue = [...batches];
    const claimNextBatch = vi.fn(() => {
        const next = queue.shift();
        return next instanceof Error ? Promise.reject(next) : Promise.resolve(next);
    });
    const reportError = vi.fn();
    const runs: Deferred[] = [];
    // Each batch finishes when the test resolves or rejects its deferred
    const runBatch = () => {
        const run = deferred();
        runs.push(run);
        return run.promise;
    };
    let settled = false;
    const run = () => {
        const result = runBatches({
            workers,
            claimNextBatch,
            runBatch,
            signal: new AbortController().signal,
            reportError,
        }).finally(() => {
            settled = true;
        });
        // Observed here so a rejection is not reported as unhandled before the test awaits it
        result.catch(() => {});
        return result;
    };
    return { run, claimNextBatch, reportError, runs, isSettled: () => settled };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('runBatches', () => {
    it('runs every batch and resolves when all succeed', async () => {
        const { run, claimNextBatch, runs } = makeBatchLoop([makeBatch('a'), makeBatch('b'), makeBatch('c')], 2);
        const result = run();
        await vi.waitFor(() => expect(runs).toHaveLength(2));
        runs[0].resolve();
        await vi.waitFor(() => expect(runs).toHaveLength(3));
        runs[1].resolve();
        runs[2].resolve();
        await expect(result).resolves.toBeUndefined();
        expect(claimNextBatch).toHaveBeenCalledTimes(4);
    });

    it('claims a batch only when a worker is free', async () => {
        const { run, claimNextBatch, runs } = makeBatchLoop([makeBatch('a'), makeBatch('b')], 1);
        const result = run();
        await vi.waitFor(() => expect(runs).toHaveLength(1));
        await flush();
        // The second batch stays on the queue for other shards while the only worker is busy
        expect(claimNextBatch).toHaveBeenCalledTimes(1);

        runs[0].resolve();
        await vi.waitFor(() => expect(runs).toHaveLength(2));
        expect(claimNextBatch).toHaveBeenCalledTimes(2);
        runs[1].resolve();
        await expect(result).resolves.toBeUndefined();
    });

    it('waits for running batches after one fails and stops claiming new ones', async () => {
        const error = new Error('saveTestResult failed');
        const { run, claimNextBatch, runs, isSettled } = makeBatchLoop(
            ['a', 'b', 'c', 'd', 'e'].map((id) => makeBatch(id)),
            3,
        );
        const result = run();
        await vi.waitFor(() => expect(runs).toHaveLength(3));
        expect(claimNextBatch).toHaveBeenCalledTimes(3);

        runs[0].reject(error);
        await flush();
        // No batch is claimed after the error, but the running ones finish
        expect(claimNextBatch).toHaveBeenCalledTimes(3);
        expect(isSettled()).toBe(false);

        runs[1].resolve();
        await flush();
        expect(isSettled()).toBe(false);

        runs[2].resolve();
        await expect(result).rejects.toBe(error);
        expect(runs).toHaveLength(3);
    });

    it('waits for running batches when claiming the next batch fails', async () => {
        const error = new Error('getNextTest failed');
        const { run, claimNextBatch, runs, isSettled } = makeBatchLoop([makeBatch('a'), error, makeBatch('b')], 2);
        const result = run();
        await vi.waitFor(() => expect(claimNextBatch).toHaveBeenCalledTimes(2));
        await flush();
        expect(runs).toHaveLength(1);
        expect(isSettled()).toBe(false);

        runs[0].resolve();
        await expect(result).rejects.toBe(error);
        expect(claimNextBatch).toHaveBeenCalledTimes(2);
    });

    it('throws the first error and reports the others', async () => {
        const first = new Error('first');
        const second = new Error('second');
        const { run, reportError, runs } = makeBatchLoop([makeBatch('a'), makeBatch('b')], 2);
        const result = run();
        await vi.waitFor(() => expect(runs).toHaveLength(2));
        runs[0].reject(first);
        await flush();
        runs[1].reject(second);
        await expect(result).rejects.toBe(first);
        expect(reportError).toHaveBeenCalledTimes(1);
        expect(reportError).toHaveBeenCalledWith('Batch failed: second');
    });
});
