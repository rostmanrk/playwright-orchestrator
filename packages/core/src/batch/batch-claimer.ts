import { inject, injectable } from 'inversify';
import type { RemainingCounters, ShardHandler } from '../adapters/shard-handler.js';
import type { BaseOptions, TestItem, TestRunConfig } from '../types/adapters.js';
import { BatchMode, Grouping } from '../types/adapters.js';
import { SYMBOLS } from '../symbols.js';

/** Claims a test, from the project's queue when `project` is given and the run groups by project */
type ClaimTest = (project?: string) => Promise<TestItem | undefined>;

type BatchPolicy = (
    claim: ClaimTest,
    getCounters: () => Promise<RemainingCounters>,
    options: BaseOptions,
) => Promise<TestItem[]>;

const TIME_THRESHOLD = 0.1;

const policies: Record<BatchMode, BatchPolicy> = {
    [BatchMode.Off]: async (claim) => {
        const test = await claim();
        return test ? [test] : [];
    },
    [BatchMode.Count]: async (claim, _getCounters, { batchTarget }) => {
        const batch: TestItem[] = [];
        let test: TestItem | undefined;
        for (let i = 0; i < batchTarget!; i++) {
            test = await claim(test?.meta.projects[0]);
            if (!test) break;
            batch.push(test);
        }
        return batch;
    },
    [BatchMode.Time]: async (claim, _getCounters, { batchTarget }) => {
        const batch: TestItem[] = [];
        let budget = batchTarget! * 1000;
        const threshold = budget * TIME_THRESHOLD;
        let test: TestItem | undefined;
        while (budget + threshold > (test?.ema ?? 0)) {
            test = await claim(test?.meta.projects[0]);
            if (!test) break;
            batch.push(test);
            budget -= test.ema;
        }
        return batch;
    },
    // docs/decisions/0016
    [BatchMode.Auto]: async (claim, getCounters) => {
        const batch: TestItem[] = [];
        let accumulated = 0;
        const counters = await getCounters();
        while (true) {
            if (batch.length > 0) {
                const remainingCount = counters.remainingCount - batch.length;
                const remainingTime = counters.remainingTime - accumulated;
                if (remainingCount <= 0) break;
                const budget = remainingTime / Math.sqrt(remainingCount);
                const cap = Math.ceil(Math.sqrt(remainingCount));
                if (accumulated >= budget || batch.length >= cap) break;
            }
            const test = await claim(batch[0]?.meta.projects[0]);
            if (!test) break;
            batch.push(test);
            accumulated += test.ema;
        }
        return batch;
    },
};

/** Claims the next batch of tests for the run's batch mode (docs/architecture/scheduling.md) */
@injectable()
export class BatchClaimer {
    constructor(@inject(SYMBOLS.ShardHandler) private readonly shardHandler: ShardHandler) {}

    /** `undefined` when the queue is empty */
    async claimNextBatch(config: TestRunConfig): Promise<TestItem[] | undefined> {
        const claim: ClaimTest = (project) =>
            config.options.grouping === Grouping.Test || !project
                ? this.shardHandler.getNextTest(config)
                : this.shardHandler.getNextTestByProject(project);
        const batch = await policies[config.options.batchMode](
            claim,
            () => this.shardHandler.getRemainingCounters(),
            config.options,
        );
        return batch.length > 0 ? batch : undefined;
    }
}
