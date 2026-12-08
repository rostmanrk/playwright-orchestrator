import type { TestItem } from '../types/adapters.js';

export interface BatchLoopOptions {
    workers: number;
    /** Resolves `undefined` when the queue is empty */
    claimNextBatch: () => Promise<TestItem[] | undefined>;
    runBatch: (batch: TestItem[], batchNumber: number) => Promise<void>;
    /** Stops claiming; running batches still finish */
    signal: AbortSignal;
    reportError: (message: string) => void;
}

/**
 * Runs up to `workers` batches at a time until the queue is empty.
 * After an error no batch is claimed, the running ones finish, and the first error is thrown.
 */
export async function runBatches({
    workers,
    claimNextBatch,
    runBatch,
    signal,
    reportError,
}: BatchLoopOptions): Promise<void> {
    const runningBatches = new Set<Promise<void>>();
    const errors: unknown[] = [];
    const tryClaimNextBatch = async () => {
        if (signal.aborted || errors.length > 0) return undefined;
        try {
            return await claimNextBatch();
        } catch (error) {
            errors.push(error);
            return undefined;
        }
    };
    let batchNumber = 0;
    let queueEmpty = false;
    while (true) {
        // Claim only with a free worker (docs/decisions/0007)
        while (!queueEmpty && runningBatches.size < workers) {
            const batch = await tryClaimNextBatch();
            if (!batch) {
                queueEmpty = true;
                break;
            }
            batchNumber++;
            const batchPromise = runBatch(batch, batchNumber)
                .catch((error: unknown) => {
                    errors.push(error);
                })
                .finally(() => {
                    runningBatches.delete(batchPromise);
                });
            runningBatches.add(batchPromise);
        }
        if (runningBatches.size === 0) break;
        await Promise.race(runningBatches);
    }
    if (errors.length === 0) return;
    for (const error of errors.slice(1)) {
        reportError(`Batch failed: ${error instanceof Error ? error.message : String(error)}`);
    }
    throw errors[0];
}
