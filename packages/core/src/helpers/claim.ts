import type { TestRun } from '../types/adapters.js';

/** Default for `--heartbeat-interval`: how often a running shard moves its `aliveUntil` forward */
export const DEFAULT_HEARTBEAT_INTERVAL = 15 * 1000;

/** Default for `--heartbeat-timeout`: how long a shard counts as alive after its last heartbeat */
export const DEFAULT_HEARTBEAT_TIMEOUT = 60 * 1000;

/** `aliveUntil` a shard writes when it starts and on each heartbeat */
export function getAliveUntil(heartbeatTimeout: number, now = Date.now()): number {
    return now + heartbeatTimeout;
}

/** Shards whose claims a repeat run re-queues: expired ones and the current shard (docs/decisions/0006) */
export function getDeadShardIds(
    shards: TestRun['shards'] | undefined,
    currentShardId: string,
    now = Date.now(),
): string[] {
    const expired = Object.entries(shards ?? {})
        .filter(([shardId, shard]) => shardId !== currentShardId && (shard.aliveUntil ?? 0) < now)
        .map(([shardId]) => shardId);
    return [currentShardId, ...expired];
}
