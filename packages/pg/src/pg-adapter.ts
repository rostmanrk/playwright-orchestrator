import { EMPTY_TEST_HISTORY } from '@playwright-orchestrator/core';
import type {
    Adapter,
    HistoryItem,
    RecordResult,
    TestItem,
    TestRunReport,
    TestStatus,
} from '@playwright-orchestrator/core';
import { injectable, inject } from 'inversify';
import type { CreateArgs } from './create-args.js';
import { PgPool } from './pg-pool.js';
import pg from 'pg';
import { PG_CONFIG, PG_POOL } from './symbols.js';
import { lockTestInfoNames } from './test-info-inserts.js';

@injectable()
export class PostgreSQLAdapter implements Adapter {
    private readonly configTable: string;
    private readonly testsTable: string;
    private readonly testInfoTable: string;
    private readonly testInfoHistoryTable: string;
    private readonly pool: pg.Pool;

    constructor(@inject(PG_CONFIG) { tableNamePrefix }: CreateArgs, @inject(PG_POOL) pgPool: PgPool) {
        this.pool = pgPool.pool;
        this.configTable = pg.escapeIdentifier(`${tableNamePrefix}_test_runs`);
        this.testsTable = pg.escapeIdentifier(`${tableNamePrefix}_tests`);
        this.testInfoTable = pg.escapeIdentifier(`${tableNamePrefix}_test_info`);
        this.testInfoHistoryTable = pg.escapeIdentifier(`${tableNamePrefix}_test_info_history`);
    }

    async getReportData(runId: string): Promise<TestRunReport> {
        const {
            rows: [row],
        } = await this.pool.query({
            text: `SELECT config, shards FROM ${this.configTable} WHERE id = $1`,
            values: [runId],
        });
        const { config, shards } = row ?? {};
        if (!config) throw new Error(`Run ${runId} not found`);
        const { rows } = await this.pool.query({
            text: `SELECT report FROM ${this.testsTable} WHERE run_id = $1 AND report IS NOT NULL`,
            values: [runId],
        });
        return { runId, config, shards, tests: rows.map(({ report }) => report) };
    }

    async recordTestResult(runId: string, test: TestItem, record: RecordResult): Promise<void> {
        const client = await this.pool.connect();
        try {
            await client.query('BEGIN');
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
            await client.query('COMMIT');
        } catch (e) {
            await client.query('ROLLBACK');
            throw e;
        } finally {
            client.release();
        }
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
