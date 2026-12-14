import { injectable, inject } from 'inversify';
import type { HistoryItem, RecordResult, ShardHandler, TestRunContext } from '@playwright-orchestrator/core';
import {
    EMPTY_TEST_HISTORY,
    getAliveUntil,
    getDeadShardIds,
    RunStatus,
    SYMBOLS,
    TestStatus,
} from '@playwright-orchestrator/core';
import type { TestItem, TestRunConfig } from '@playwright-orchestrator/core';
import type { CreateArgs } from './create-args.js';
import { PgPool } from './pg-pool.js';
import pg from 'pg';
import { PG_CONFIG, PG_POOL } from './symbols.js';
import { lockTestInfoNames } from './test-info-inserts.js';

@injectable()
export class PgShardHandler implements ShardHandler {
    private readonly configTable: string;
    private readonly testsTable: string;
    private readonly testInfoTable: string;
    private readonly testInfoHistoryTable: string;

    constructor(
        @inject(PG_CONFIG) { tableNamePrefix }: CreateArgs,
        @inject(PG_POOL) private readonly pool: PgPool,
        @inject(SYMBOLS.RunContext) private readonly runContext: TestRunContext,
    ) {
        this.configTable = pg.escapeIdentifier(`${tableNamePrefix}_test_runs`);
        this.testsTable = pg.escapeIdentifier(`${tableNamePrefix}_tests`);
        this.testInfoTable = pg.escapeIdentifier(`${tableNamePrefix}_test_info`);
        this.testInfoHistoryTable = pg.escapeIdentifier(`${tableNamePrefix}_test_info_history`);
    }
    async claimNextTest(project?: string): Promise<TestItem | undefined> {
        const { runId } = this.runContext;
        const projectFilter = project ? `AND meta->'projects' @> to_jsonb(ARRAY[$5]::text[])` : '';
        const values: unknown[] = [runId, TestStatus.Ready, TestStatus.Ongoing, this.runContext.shardId];
        if (project) values.push(project);
        return this.pool.transaction(async (client) => {
            const result = await client.query({
                text: `WITH next_test AS (
                    SELECT order_num FROM ${this.testsTable}
                    WHERE run_id = $1 AND status = $2 ${projectFilter}
                    ORDER BY order_num
                    LIMIT 1
                    FOR UPDATE SKIP LOCKED
                )
                UPDATE ${this.testsTable} t
                SET status = $3, updated = NOW(), meta = jsonb_set(meta, '{shardId}', to_jsonb($4::text))
                FROM next_test
                WHERE t.run_id = $1 AND t.order_num = next_test.order_num
                RETURNING *`,
                values,
            });
            if (result.rowCount === 0) {
                return undefined;
            }
            const { timeout, ema, order_num, test_id, meta } = result.rows[0];
            await client.query({
                text: `UPDATE ${this.configTable}
                SET config = jsonb_set(jsonb_set(config,
                    '{remainingCount}', ((config->>'remainingCount')::bigint - 1)::text::jsonb),
                    '{remainingTime}', ((config->>'remainingTime')::float - $2)::text::jsonb)
                WHERE id = $1`,
                values: [runId, ema],
            });
            return {
                timeout,
                ema,
                order: order_num,
                testId: test_id,
                meta,
            };
        });
    }

    async startShard(): Promise<TestRunConfig> {
        const { runId, shardId } = this.runContext;
        return this.pool.transaction(async (client) => {
            const result = await client.query({
                text: `SELECT * FROM ${this.configTable} WHERE id = $1 FOR UPDATE`,
                values: [runId],
            });
            if (result.rowCount === 0) {
                throw new Error(`Run ${runId} not found`);
            }
            const { status: statusBefore, shards } = result.rows[0];
            if (statusBefore === RunStatus.Finished) {
                await client.query({
                    text: `UPDATE ${this.testsTable}
                    SET status = $3, updated = NOW()
                    WHERE run_id = $1 AND status = $2 AND meta->>'shardId' = ANY($4::text[])`,
                    values: [runId, TestStatus.Ongoing, TestStatus.Ready, getDeadShardIds(shards, shardId)],
                });
            }
            if (statusBefore === RunStatus.Created || statusBefore === RunStatus.Finished) {
                await client.query({
                    text: `UPDATE ${this.testsTable}
                    SET updated = NOW(), status = $3
                    WHERE run_id = $1 AND status = $2;`,
                    values: [runId, TestStatus.Failed, TestStatus.Ready],
                });
                await client.query({
                    text: `UPDATE ${this.configTable}
                    SET status = (CASE
                        WHEN status = $2 THEN ${RunStatus.Run}
                        ELSE ${RunStatus.RepeatRun}
                    END),
                    updated = NOW()
                    WHERE id = $1;`,
                    values: [runId, RunStatus.Created],
                });
                if (statusBefore === RunStatus.Finished) {
                    await client.query({
                        text: `UPDATE ${this.configTable}
                        SET config = jsonb_set(jsonb_set(config,
                            '{remainingCount}', (SELECT COUNT(*) FROM ${this.testsTable} WHERE run_id = $1 AND status = ${TestStatus.Ready})::text::jsonb),
                            '{remainingTime}', (SELECT COALESCE(SUM(ema), 0) FROM ${this.testsTable} WHERE run_id = $1 AND status = ${TestStatus.Ready})::text::jsonb)
                        WHERE id = $1`,
                        values: [runId],
                    });
                }
            }
            await client.query({
                text: `UPDATE ${this.configTable}
                SET shards = jsonb_set(
                    shards,
                    $2,
                    COALESCE(
                        shards->$3::text,
                        jsonb_build_object('shardId', $3::text, 'started', (EXTRACT(EPOCH FROM NOW()) * 1000)::bigint)
                    ) || jsonb_build_object('aliveUntil', $4::bigint)
                )
                WHERE id = $1;`,
                values: [runId, `{${shardId}}`, shardId, getAliveUntil(this.runContext.heartbeatTimeout)],
            });
            return result.rows[0].config;
        });
    }

    async heartbeat(): Promise<void> {
        const { runId, shardId, heartbeatTimeout } = this.runContext;
        await this.pool.query({
            text: `UPDATE ${this.configTable} SET shards = jsonb_set(shards, $2, to_jsonb($3::bigint)) WHERE id = $1`,
            values: [runId, `{${shardId},aliveUntil}`, getAliveUntil(heartbeatTimeout)],
        });
    }

    async finishShard(): Promise<void> {
        const { runId, shardId } = this.runContext;
        await this.pool.query(
            `UPDATE ${this.configTable}
            SET status = $2,
            updated = NOW(),
            shards = CASE WHEN shards #>> $3::text[] IS NULL
                THEN jsonb_set(shards, $3, to_jsonb((EXTRACT(EPOCH FROM NOW()) * 1000)::bigint))
                ELSE shards END
            WHERE id = $1;`,
            [runId, RunStatus.Finished, `{${shardId},finished}`],
        );
    }

    async getRemainingCounters(): Promise<{ remainingCount: number; remainingTime: number }> {
        const { runId } = this.runContext;
        const result = await this.pool.query({
            text: `SELECT config->>'remainingCount' AS remaining_count, config->>'remainingTime' AS remaining_time FROM ${this.configTable} WHERE id = $1`,
            values: [runId],
        });
        if (result.rowCount === 0) return { remainingCount: 0, remainingTime: 0 };
        const { remaining_count, remaining_time } = result.rows[0];
        return {
            remainingCount: Math.max(0, Number(remaining_count ?? 0)),
            remainingTime: Math.max(0, Number(remaining_time ?? 0)),
        };
    }

    async recordTestResult(test: TestItem, record: RecordResult): Promise<void> {
        const { runId } = this.runContext;
        await this.pool.transaction(async (client) => {
            const { id, ema } = await this.lockTestInfo(client, test.testId);
            const { rows } = await client.query({
                text: `SELECT status, duration, EXTRACT(EPOCH FROM updated) * 1000 AS updated
                       FROM ${this.testInfoHistoryTable} WHERE test_info_id = $1 ORDER BY id`,
                values: [id],
            });
            const history: HistoryItem[] = rows.map(({ status, duration, updated }) => ({
                status: +status as TestStatus,
                duration,
                updated: +updated,
            }));
            const recorded = record({ ema, history });
            await client.query({
                text: `UPDATE ${this.testInfoTable} SET ema = $1 WHERE id = $2`,
                values: [recorded.ema, id],
            });
            await client.query({
                text: `DELETE FROM ${this.testInfoHistoryTable} WHERE test_info_id = $1`,
                values: [id],
            });
            await client.query({
                text: `INSERT INTO ${this.testInfoHistoryTable} (status, duration, updated, test_info_id)
                       SELECT item.status, item.duration, to_timestamp(item.updated / 1000.0) AT TIME ZONE 'UTC', $2
                       FROM jsonb_to_recordset($1) AS item(status INT, duration FLOAT, updated FLOAT)`,
                values: [JSON.stringify(recorded.history), id],
            });
            await client.query({
                text: `UPDATE ${this.testsTable} SET status = $1, updated = NOW(), report = $2
                       WHERE run_id = $3 AND order_num = $4`,
                values: [recorded.report.status, recorded.report, runId, test.order],
            });
        });
    }

    private async lockTestInfo(client: pg.PoolClient, testId: string): Promise<{ id: number; ema: number }> {
        const selectForUpdate = {
            text: `SELECT id, ema FROM ${this.testInfoTable} WHERE name = $1 ORDER BY id LIMIT 1 FOR UPDATE`,
            values: [testId],
        };
        const {
            rows: [testInfo],
        } = await client.query(selectForUpdate);
        if (testInfo) return testInfo;
        await lockTestInfoNames(client, this.testInfoTable, [testId]);
        const {
            rows: [insertedMeanwhile],
        } = await client.query(selectForUpdate);
        if (insertedMeanwhile) return insertedMeanwhile;
        const {
            rows: [created],
        } = await client.query({
            text: `INSERT INTO ${this.testInfoTable} (name, ema) VALUES ($1, $2) RETURNING id, ema`,
            values: [testId, EMPTY_TEST_HISTORY.ema],
        });
        return created;
    }
}
