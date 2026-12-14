import type { TestItem, TestRunConfig } from '../types/adapters.js';
import type { RecordResult } from './result-recording.js';

export interface RemainingCounters {
    remainingCount: number;
    remainingTime: number;
}

export interface ShardHandler {
    /**
     * Records the shard, or refreshes the record of a shard with the same id, with `aliveUntil` from `getAliveUntil`.
     * A repeat run (on a finished run) also queues again the claimed tests without a result whose shard is dead
     * (`getDeadShardIds`).
     */
    startShard(): Promise<TestRunConfig>;
    finishShard(): Promise<void>;
    /**
     * Claims the next test, or with `project` the next test of that project, recording the current shard in
     * `meta.shardId`. Called after `startShard`.
     */
    claimNextTest(project?: string): Promise<TestItem | undefined>;
    /** Moves the current shard's `aliveUntil` forward, so its claimed tests are not queued again while it runs */
    heartbeat(): Promise<void>;
    getRemainingCounters(): Promise<RemainingCounters>;
    /**
     * Loads, records and stores the test history and report row in one atomic step, then releases the test's claim;
     * see docs/architecture/adapters.md
     */
    recordTestResult(test: TestItem, record: RecordResult): Promise<void>;
}
