import { TestStatus } from '@playwright-orchestrator/core';
import type {
    Adapter,
    HistoryItem,
    RecordResult,
    TestItem,
    TestReport,
    TestRunConfig,
    TestRunReport,
    TestShard,
} from '@playwright-orchestrator/core';
import { injectable, inject } from 'inversify';
import type { CreateArgs } from './create-args.js';
import { RedisConnection } from './redis-connection.js';
import { redisKeys, type RedisKeys } from './redis-keys.js';
import { WatchError } from 'redis';
import { REDIS_CONFIG, REDIS_CONNECTION } from './symbols.js';

const MAX_RECORD_ATTEMPTS = 10;

@injectable()
export class RedisAdapter implements Adapter {
    private readonly keys: RedisKeys;
    private readonly ttl: number;
    private readonly connection: RedisConnection;

    constructor(
        @inject(REDIS_CONFIG) { namePrefix, ttl }: CreateArgs,
        @inject(REDIS_CONNECTION) connection: RedisConnection,
    ) {
        this.keys = redisKeys(namePrefix);
        this.ttl = ttl * 24 * 60 * 60;
        this.connection = connection;
    }

    async getReportData(runId: string): Promise<TestRunReport> {
        const client = await this.connection.getClient();
        const { config, shards } = await this.loadTestRunConfig(runId);
        const keys = this.keys.run(runId);
        let entries = await client.hVals(keys.reports);
        if (entries.length === 0) {
            entries = await client.lRange(keys.legacyReports, 0, -1);
        }
        return { runId, config, shards, tests: entries.map((entry) => JSON.parse(entry) as TestReport) };
    }

    async recordTestResult(runId: string, test: TestItem, record: RecordResult): Promise<void> {
        const client = await this.connection.getClient();
        for (let attempt = 1; ; attempt++) {
            try {
                await client.executeIsolated((isolatedClient) =>
                    this.recordWatched(isolatedClient, runId, test, record),
                );
                return;
            } catch (error) {
                if (!(error instanceof WatchError) || attempt >= MAX_RECORD_ATTEMPTS) throw error;
            }
        }
    }

    /** `exec` throws `WatchError` when another client changed the test history after it was read */
    private async recordWatched(
        client: Awaited<ReturnType<RedisConnection['getClient']>>,
        runId: string,
        test: TestItem,
        record: RecordResult,
    ): Promise<void> {
        const testInfoKeys = this.keys.testInfo(test.testId);
        const runKeys = this.keys.run(runId);
        await client.watch([testInfoKeys.history, testInfoKeys.ema]);
        const [ema, history] = await Promise.all([
            client.get(testInfoKeys.ema),
            client.lRange(testInfoKeys.history, 0, -1),
        ]);
        const recorded = record({
            ema: +(ema ?? 0),
            history: history.map((item) => JSON.parse(item) as HistoryItem),
        });
        const transaction = client.multi().del(testInfoKeys.history);
        if (recorded.history.length > 0) {
            transaction.rPush(
                testInfoKeys.history,
                recorded.history.map((item) => JSON.stringify(item)),
            );
        }
        transaction
            .expire(testInfoKeys.history, this.ttl)
            .set(testInfoKeys.ema, recorded.ema, { EX: this.ttl })
            .set(testInfoKeys.fails, recorded.report.fails, { EX: this.ttl })
            .hSet(runKeys.reports, test.testId, JSON.stringify(recorded.report))
            .expire(runKeys.reports, this.ttl)
            .hDel(runKeys.claimed, test.testId)
            .hDel(runKeys.claimedShards, test.testId);
        if (recorded.report.status === TestStatus.Failed) {
            transaction.rPush(runKeys.failed, JSON.stringify(test));
        }
        await transaction.exec();
    }

    private async loadTestRunConfig(
        runId: string,
    ): Promise<{ config: TestRunConfig; shards: Record<string, TestShard> }> {
        const client = await this.connection.getClient();
        const keys = this.keys.run(runId);
        const [config, shards] = (await client.multi().get(keys.config).hGetAll(keys.shards).exec()) as [
            string | null,
            Record<string, string> | null,
        ];
        if (!config) {
            throw new Error(`Run ${runId} not found`);
        }
        return {
            config: JSON.parse(config),
            shards: Object.fromEntries(Object.entries(shards ?? {}).map(([id, data]) => [id, JSON.parse(data)])),
        };
    }
}
