import { describe, it, expect } from 'vitest';
import { redisKeys } from '../../packages/redis/src/redis-keys.js';

describe('redisKeys', () => {
    const keys = redisKeys('pw');

    it('names the keys of a run', () => {
        const { queue, ...named } = keys.run('run-id');

        expect(named).toEqual({
            config: 'pw:TR:run-id:config',
            status: 'pw:TR:run-id:status',
            updated: 'pw:TR:run-id:updated',
            shards: 'pw:TR:run-id:shards',
            heartbeats: 'pw:TR:run-id:heartbeats',
            remainingCount: 'pw:TR:run-id:remainingCount',
            remainingTime: 'pw:TR:run-id:remainingTime',
            reports: 'pw:TR:run-id:reports',
            legacyReports: 'pw:TR:run-id:report',
            failed: 'pw:T:run-id:failed',
            claimed: 'pw:T:run-id:claimed',
            claimedShards: 'pw:T:run-id:claimed:shard',
        });
        expect(queue()).toBe('pw:T:run-id:queue');
        expect(queue('chromium')).toBe('pw:T:run-id:queue:chromium');
        expect(queue('')).toBe('pw:T:run-id:queue:');
    });

    it('names the keys of a test history shared by every run', () => {
        expect(keys.testHistory('test-id')).toEqual({
            ema: 'pw:TI:test-id:ema',
            history: 'pw:TI:test-id:history',
            fails: 'pw:TI:test-id:fails',
            created: 'pw:TI:test-id:created',
        });
    });
});
