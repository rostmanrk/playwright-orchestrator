import { injectable, inject } from 'inversify';
import type {
    HistoryItem,
    RecordResult,
    ShardHandler,
    TestRunConfig,
    TestRunContext,
    TestShard,
} from '@playwright-orchestrator/core';
import { getAliveUntil, getDeadShardIds, RunStatus, SYMBOLS, TestStatus } from '@playwright-orchestrator/core';
import type { TestItem } from '@playwright-orchestrator/core';
import type { CreateArgs } from './create-args.js';
import { RedisConnection } from './redis-connection.js';
import { redisKeys, type RedisKeys } from './redis-keys.js';
import { REDIS_CONFIG, REDIS_CONNECTION } from './symbols.js';
import { WatchError } from 'redis';

const MAX_RECORD_ATTEMPTS = 10;

/**
 * Records a popped test in the run's hash of claimed tests (KEYS[1]), with the claiming shard in KEYS[2].
 * ARGV[1] is the TTL, ARGV[2] the shard id.
 * The item is kept as the raw string: decoding and encoding it with cjson would corrupt empty arrays.
 */
const RECORD_CLAIM = `
local function recordClaim(item)
    local testId = cjson.decode(item).testId
    redis.call('HSET', KEYS[1], testId, item)
    redis.call('HSET', KEYS[2], testId, ARGV[2])
    redis.call('EXPIRE', KEYS[1], ARGV[1])
    redis.call('EXPIRE', KEYS[2], ARGV[1])
    return item
end`;

/** Rewrites a queue list in the order the run was created in: `order` ascending, as pg and mysql hand tests out */
const SORT_QUEUE = `
local function sortQueue(key)
    local items = redis.call('LRANGE', key, 0, -1)
    local orders = {}
    for i = 1, #items do orders[items[i]] = cjson.decode(items[i]).order end
    table.sort(items, function(left, right) return orders[left] < orders[right] end)
    redis.call('DEL', key)
    for i = 1, #items do redis.call('RPUSH', key, items[i]) end
end`;

@injectable()
export class RedisShardHandler implements ShardHandler {
    private readonly keys: RedisKeys;
    private readonly connection: RedisConnection;
    private readonly ttl: number;
    /** The run's project names, loaded by `startShard`, for the per-project queue keys */
    private projectNames: string[] = [];

    constructor(
        @inject(REDIS_CONFIG) { namePrefix, ttl }: CreateArgs,
        @inject(REDIS_CONNECTION) connection: RedisConnection,
        @inject(SYMBOLS.RunContext) private readonly runContext: TestRunContext,
    ) {
        this.keys = redisKeys(namePrefix);
        this.connection = connection;
        this.ttl = ttl * 24 * 60 * 60;
    }
    async claimNextTest(project?: string): Promise<TestItem | undefined> {
        return project ? this.claimFromProjectQueue(project) : this.claimFromAnyQueue();
    }

    private async claimFromProjectQueue(project: string): Promise<TestItem | undefined> {
        const runKeys = this.keys.run(this.runContext.runId);
        const client = await this.connection.getClient();
        const script = `${RECORD_CLAIM}
local item = redis.call('LPOP', KEYS[3])
if item then
    return recordClaim(item)
end
return nil`;
        const res = (await client.eval(script, {
            keys: [runKeys.claimed, runKeys.claimedShards, runKeys.queue(project)],
            arguments: [String(this.ttl), this.runContext.shardId],
        })) as string | null;
        if (!res) return undefined;
        const test: TestItem = JSON.parse(res);
        await this.decrementCounters(test.ema);
        return test;
    }

    private async claimFromAnyQueue(): Promise<TestItem | undefined> {
        const runKeys = this.keys.run(this.runContext.runId);
        const script = `${RECORD_CLAIM}
local item = redis.call('LPOP', KEYS[3])
if item then
    return recordClaim(item)
end

local bestKey = nil
local bestLen = 0

for i = 4, #KEYS do
    local len = redis.call('LLEN', KEYS[i])
    if len > bestLen then
        bestLen = len
        bestKey = KEYS[i]
    end
end

if bestKey then
    return recordClaim(redis.call('LPOP', bestKey))
end

return nil`;
        const client = await this.connection.getClient();
        const res = (await client.eval(script, {
            // Every key the script touches goes in KEYS, so Redis ACLs and proxies see them
            keys: [
                runKeys.claimed,
                runKeys.claimedShards,
                runKeys.queue(),
                ...this.projectNames.map((project) => runKeys.queue(project)),
            ],
            arguments: [String(this.ttl), this.runContext.shardId],
        })) as string | null;
        if (!res) return undefined;
        const test: TestItem = JSON.parse(res);
        await this.decrementCounters(test.ema);
        return test;
    }

    async startShard(): Promise<TestRunConfig> {
        const { runId, shardId } = this.runContext;
        const client = await this.connection.getClient();
        const runKeys = this.keys.run(runId);
        const [dbStatus, existingShard] = (await client
            .multi()
            .get(runKeys.status)
            .hGet(runKeys.shards, shardId)
            .exec()) as [string | null, string | null];
        if (!dbStatus) throw new Error(`Run ${runId} not found`);
        const status = +dbStatus as RunStatus;

        if (status === RunStatus.Finished) {
            // Atomic Finished→RepeatRun CAS; counters are plain keys to avoid cjson (docs/decisions/0010)
            const script = `${SORT_QUEUE}
local current = redis.call('GET', KEYS[1])
if current ~= ARGV[1] then return 0 end
local items = redis.call('LRANGE', KEYS[2], 0, -1)
redis.call('DEL', KEYS[2])
local dead = {}
for i = 5, #ARGV do dead[ARGV[i]] = true end
local claimed = redis.call('HGETALL', KEYS[7])
for i = 1, #claimed, 2 do
    local testId = claimed[i]
    if dead[redis.call('HGET', KEYS[8], testId)] then
        table.insert(items, claimed[i + 1])
        redis.call('HDEL', KEYS[7], testId)
        redis.call('HDEL', KEYS[8], testId)
    end
end
local totalEma = 0
for i = 1, #items do
    redis.call('RPUSH', KEYS[3], items[i])
    totalEma = totalEma + (cjson.decode(items[i]).ema or 0)
end
sortQueue(KEYS[3])
local ttl = tonumber(ARGV[4])
-- The counters still hold the tests never claimed, so the requeued tests are added to them
redis.call('INCRBY', KEYS[4], #items)
redis.call('INCRBYFLOAT', KEYS[5], totalEma)
redis.call('EXPIRE', KEYS[4], ttl)
redis.call('EXPIRE', KEYS[5], ttl)
redis.call('SET', KEYS[1], ARGV[2], 'EX', ttl)
redis.call('SET', KEYS[6], ARGV[3], 'EX', ttl)
return 1`;
            await client.eval(script, {
                keys: [
                    runKeys.status,
                    runKeys.failed,
                    runKeys.queue(),
                    runKeys.remainingCount,
                    runKeys.remainingTime,
                    runKeys.updated,
                    runKeys.claimed,
                    runKeys.claimedShards,
                ],
                arguments: [
                    String(RunStatus.Finished),
                    String(RunStatus.RepeatRun),
                    String(new Date().getTime()),
                    String(this.ttl),
                    ...(await this.getDeadShardIds(runId)),
                ],
            });
        } else if (status === RunStatus.Created) {
            await client
                .multi()
                .set(runKeys.status, RunStatus.Run, { EX: this.ttl })
                .set(runKeys.updated, new Date().getTime(), { EX: this.ttl })
                .exec();
        }
        const multi = client
            .multi()
            .hSet(runKeys.heartbeats, this.heartbeatEntry())
            .expire(runKeys.heartbeats, this.ttl);
        if (!existingShard) {
            multi
                .hSet(runKeys.shards, { [shardId]: JSON.stringify({ shardId, started: new Date().getTime() }) })
                .expire(runKeys.shards, this.ttl);
        }
        await multi.exec();
        const config = await this.loadConfig();
        this.projectNames = config.projects.map((project) => project.name);
        return config;
    }

    private async getDeadShardIds(runId: string): Promise<string[]> {
        const client = await this.connection.getClient();
        const runKeys = this.keys.run(runId);
        const [dbShards, heartbeats] = (await client
            .multi()
            .hGetAll(runKeys.shards)
            .hGetAll(runKeys.heartbeats)
            .exec()) as unknown as [Record<string, string>, Record<string, string>];
        // aliveUntil is kept in its own hash, so a heartbeat does not rewrite the shard's JSON
        const shards = Object.fromEntries(
            Object.entries(dbShards).map(([shardId, shard]) => [
                shardId,
                { ...(JSON.parse(shard) as TestShard), aliveUntil: Number(heartbeats[shardId] ?? 0) },
            ]),
        );
        return getDeadShardIds(shards, this.runContext.shardId);
    }

    async heartbeat(): Promise<void> {
        const { heartbeats } = this.keys.run(this.runContext.runId);
        const client = await this.connection.getClient();
        await client.multi().hSet(heartbeats, this.heartbeatEntry()).expire(heartbeats, this.ttl).exec();
    }

    private heartbeatEntry(): Record<string, string> {
        const { shardId, heartbeatTimeout } = this.runContext;
        return { [shardId]: String(getAliveUntil(heartbeatTimeout)) };
    }

    async finishShard(): Promise<void> {
        const { runId, shardId } = this.runContext;
        const runKeys = this.keys.run(runId);
        const client = await this.connection.getClient();
        const dbShards = await client.hGet(runKeys.shards, shardId);
        const multi = client
            .multi()
            .set(runKeys.status, RunStatus.Finished, { EX: this.ttl })
            .set(runKeys.updated, new Date().getTime(), { EX: this.ttl });
        if (dbShards) {
            const shardData = JSON.parse(dbShards);
            shardData.finished ??= new Date().getTime();
            multi.hSet(runKeys.shards, { [shardId]: JSON.stringify(shardData) }).expire(runKeys.shards, this.ttl);
        }
        await multi.exec();
    }

    private async loadConfig(): Promise<TestRunConfig> {
        const { runId } = this.runContext;
        const client = await this.connection.getClient();
        const config = await client.get(this.keys.run(runId).config);
        if (!config) throw new Error(`Run ${runId} not found`);
        return JSON.parse(config);
    }

    async getRemainingCounters(): Promise<{ remainingCount: number; remainingTime: number }> {
        const runKeys = this.keys.run(this.runContext.runId);
        const client = await this.connection.getClient();
        const [count, time] = (await client.multi().get(runKeys.remainingCount).get(runKeys.remainingTime).exec()) as [
            string | null,
            string | null,
        ];
        return {
            remainingCount: Math.max(0, Number(count ?? 0)),
            remainingTime: Math.max(0, Number(time ?? 0)),
        };
    }

    private async decrementCounters(ema: number): Promise<void> {
        const runKeys = this.keys.run(this.runContext.runId);
        const client = await this.connection.getClient();
        await client.multi().incrBy(runKeys.remainingCount, -1).incrByFloat(runKeys.remainingTime, -ema).exec();
    }

    async recordTestResult(test: TestItem, record: RecordResult): Promise<void> {
        const client = await this.connection.getClient();
        for (let attempt = 1; ; attempt++) {
            try {
                await client.executeIsolated((isolatedClient) => this.recordWatched(isolatedClient, test, record));
                return;
            } catch (error) {
                if (!(error instanceof WatchError) || attempt >= MAX_RECORD_ATTEMPTS) throw error;
            }
        }
    }

    /** `exec` throws `WatchError` when another client changed the test history after it was read */
    private async recordWatched(
        client: Awaited<ReturnType<RedisConnection['getClient']>>,
        test: TestItem,
        record: RecordResult,
    ): Promise<void> {
        const historyKeys = this.keys.testHistory(test.testId);
        const runKeys = this.keys.run(this.runContext.runId);
        await client.watch([historyKeys.history, historyKeys.ema]);
        const [ema, history] = await Promise.all([
            client.get(historyKeys.ema),
            client.lRange(historyKeys.history, 0, -1),
        ]);
        const recorded = record({
            ema: +(ema ?? 0),
            history: history.map((item) => JSON.parse(item) as HistoryItem),
        });
        const transaction = client.multi().del(historyKeys.history);
        if (recorded.history.length > 0) {
            transaction.rPush(
                historyKeys.history,
                recorded.history.map((item) => JSON.stringify(item)),
            );
        }
        transaction
            .expire(historyKeys.history, this.ttl)
            .set(historyKeys.ema, recorded.ema, { EX: this.ttl })
            .set(historyKeys.fails, recorded.report.fails, { EX: this.ttl })
            .hSet(runKeys.reports, test.testId, JSON.stringify(recorded.report))
            .expire(runKeys.reports, this.ttl)
            .hDel(runKeys.claimed, test.testId)
            .hDel(runKeys.claimedShards, test.testId);
        if (recorded.report.status === TestStatus.Failed) {
            transaction.rPush(runKeys.failed, JSON.stringify(test));
        }
        await transaction.exec();
    }
}
