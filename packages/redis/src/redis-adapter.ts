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
import { WatchError } from 'redis';
import { REDIS_CONFIG, REDIS_CONNECTION } from './symbols.js';

const TEST_INFO = 'TI';
const TESTS = 'T';
const TEST_RUN = 'TR';
const MAX_RECORD_ATTEMPTS = 10;

@injectable()
export class RedisAdapter implements Adapter {
    private readonly _namePrefix: string;
    private readonly ttl: number;
    private readonly connection: RedisConnection;

    constructor(
        @inject(REDIS_CONFIG) { namePrefix, ttl }: CreateArgs,
        @inject(REDIS_CONNECTION) connection: RedisConnection,
    ) {
        this._namePrefix = namePrefix;
        this.ttl = ttl * 24 * 60 * 60;
        this.connection = connection;
    }

    async getReportData(runId: string): Promise<TestRunReport> {
        const client = await this.connection.getClient();
        const { config, shards } = await this.loadTestRunConfig(runId);
        const baseKey = `${this._namePrefix}:${TEST_RUN}:${runId}`;
        let entries = await client.hVals(`${baseKey}:reports`);
        if (entries.length === 0) {
            // Runs saved by older versions kept every result in a list
            entries = await client.lRange(`${baseKey}:report`, 0, -1);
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
        const testInfoKey = `${this._namePrefix}:${TEST_INFO}:${test.testId}`;
        const historyKey = `${testInfoKey}:history`;
        const emaKey = `${testInfoKey}:ema`;
        await client.watch([historyKey, emaKey]);
        const [ema, history] = await Promise.all([client.get(emaKey), client.lRange(historyKey, 0, -1)]);
        const recorded = record({
            ema: +(ema ?? 0),
            history: history.map((item) => JSON.parse(item) as HistoryItem),
        });
        const reportKey = `${this._namePrefix}:${TEST_RUN}:${runId}:reports`;
        const transaction = client.multi().del(historyKey);
        if (recorded.history.length > 0) {
            transaction.rPush(
                historyKey,
                recorded.history.map((item) => JSON.stringify(item)),
            );
        }
        transaction
            .expire(historyKey, this.ttl)
            .set(emaKey, recorded.ema, { EX: this.ttl })
            .set(`${testInfoKey}:fails`, recorded.report.fails, { EX: this.ttl })
            .hSet(reportKey, test.testId, JSON.stringify(recorded.report))
            .expire(reportKey, this.ttl)
            .hDel(`${this._namePrefix}:${TESTS}:${runId}:claimed`, test.testId)
            .hDel(`${this._namePrefix}:${TESTS}:${runId}:claimed:shard`, test.testId);
        if (recorded.report.status === TestStatus.Failed) {
            transaction.rPush(`${this._namePrefix}:${TESTS}:${runId}:failed`, JSON.stringify(test));
        }
        await transaction.exec();
    }

    private async loadTestRunConfig(
        runId: string,
    ): Promise<{ config: TestRunConfig; shards: Record<string, TestShard> }> {
        const client = await this.connection.getClient();
        const baseKey = `${this._namePrefix}:${TEST_RUN}:${runId}`;
        const [config, shards] = (await client
            .multi()
            .get(`${baseKey}:config`)
            .hGetAll(`${baseKey}:shards`)
            .exec()) as [string | null, Record<string, string> | null];
        if (!config) {
            throw new Error(`Run ${runId} not found`);
        }
        return {
            config: JSON.parse(config),
            shards: Object.fromEntries(Object.entries(shards ?? {}).map(([id, data]) => [id, JSON.parse(data)])),
        };
    }
}
