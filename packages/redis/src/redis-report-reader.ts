import type { ReportReader, TestReport, TestRunConfig, TestRunReport, TestShard } from '@playwright-orchestrator/core';
import { injectable, inject } from 'inversify';
import type { CreateArgs } from './create-args.js';
import { RedisConnection } from './redis-connection.js';
import { redisKeys, type RedisKeys } from './redis-keys.js';
import { REDIS_CONFIG, REDIS_CONNECTION } from './symbols.js';

@injectable()
export class RedisReportReader implements ReportReader {
    private readonly keys: RedisKeys;
    private readonly connection: RedisConnection;

    constructor(
        @inject(REDIS_CONFIG) { namePrefix }: CreateArgs,
        @inject(REDIS_CONNECTION) connection: RedisConnection,
    ) {
        this.keys = redisKeys(namePrefix);
        this.connection = connection;
    }

    async getReportData(runId: string): Promise<TestRunReport> {
        const client = await this.connection.getClient();
        const { config, shards } = await this.loadTestRunConfig(runId);
        const runKeys = this.keys.run(runId);
        let entries = await client.hVals(runKeys.reports);
        if (entries.length === 0) {
            entries = await client.lRange(runKeys.legacyReports, 0, -1);
        }
        return { runId, config, shards, tests: entries.map((entry) => JSON.parse(entry) as TestReport) };
    }

    private async loadTestRunConfig(
        runId: string,
    ): Promise<{ config: TestRunConfig; shards: Record<string, TestShard> }> {
        const client = await this.connection.getClient();
        const runKeys = this.keys.run(runId);
        const [config, shards] = (await client.multi().get(runKeys.config).hGetAll(runKeys.shards).exec()) as [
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
