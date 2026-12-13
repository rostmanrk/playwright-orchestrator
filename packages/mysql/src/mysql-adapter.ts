import type {
    Adapter,
    RecordResult,
    TestItem,
    TestReport,
    TestRunReport,
    TestShard,
    TestStatus,
} from '@playwright-orchestrator/core';
import { injectable, inject } from 'inversify';
import type { CreateArgs } from './create-args.js';
import { MySQLPool } from './mysql-pool.js';
import { PoolConnection, RowDataPacket } from 'mysql2/promise';
import { MYSQL_CONFIG, MYSQL_POOL } from './symbols.js';

interface ReportRow extends RowDataPacket {
    report: TestReport;
}

interface Run extends RowDataPacket {
    config: any;
    shards: Record<string, TestShard>;
}

interface TestInfo extends RowDataPacket {
    id: number;
    ema: number;
}

interface HistoryRow extends RowDataPacket {
    id: number;
    status: number;
    duration: number;
    updated: number;
}

@injectable()
export class MySQLAdapter implements Adapter {
    private readonly configTable: string;
    private readonly testsTable: string;
    private readonly testInfoTable: string;
    private readonly testInfoHistoryTable: string;

    constructor(
        @inject(MYSQL_CONFIG) { tableNamePrefix }: CreateArgs,
        @inject(MYSQL_POOL) private readonly pool: MySQLPool,
    ) {
        this.configTable = `${tableNamePrefix}_test_runs`;
        this.testsTable = `${tableNamePrefix}_tests`;
        this.testInfoTable = `${tableNamePrefix}_tests_info`;
        this.testInfoHistoryTable = `${tableNamePrefix}_tests_info_history`;
    }

    async getReportData(runId: string): Promise<TestRunReport> {
        const [[row]] = await this.pool.query<Run[]>({
            sql: `SELECT config, shards FROM ?? WHERE id = UUID_TO_BIN(?)`,
            values: [this.configTable, runId],
        });
        const { config, shards } = row ?? {};
        if (!config) throw new Error(`Run ${runId} not found`);
        const [rows] = await this.pool.query<ReportRow[]>({
            sql: `SELECT report FROM ?? WHERE run_id = UUID_TO_BIN(?) AND report IS NOT NULL`,
            values: [this.testsTable, runId],
        });
        return { runId, config, shards, tests: rows.map(({ report }) => report) };
    }

    async recordTestResult(runId: string, test: TestItem, record: RecordResult): Promise<void> {
        await this.pool.transaction(
            async (connection) => {
                const { id, ema } = await this.lockTestInfo(connection, test.testId);
                const [rows] = await connection.query<HistoryRow[]>({
                    sql: `SELECT id, status, duration, UNIX_TIMESTAMP(updated) * 1000 AS updated
                      FROM ?? WHERE test_info_id = ? ORDER BY id`,
                    values: [this.testInfoHistoryTable, id],
                });
                const history = rows.map(({ status, duration, updated }) => ({
                    status: status as TestStatus,
                    duration,
                    updated: +updated,
                }));
                const recorded = record({ ema, history });
                await connection.query({
                    sql: `UPDATE ?? SET ema = ? WHERE id = ?`,
                    values: [this.testInfoTable, recorded.ema, id],
                });
                if (rows.length > 0) {
                    await connection.query({
                        sql: `DELETE FROM ?? WHERE id IN (?)`,
                        values: [this.testInfoHistoryTable, rows.map((row) => row.id)],
                    });
                }
                if (recorded.history.length > 0) {
                    await connection.query({
                        sql: `INSERT INTO ?? (status, duration, updated, test_info_id) VALUES ${recorded.history
                            .map(() => '(?, ?, FROM_UNIXTIME(? / 1000), ?)')
                            .join(', ')}`,
                        values: [
                            this.testInfoHistoryTable,
                            ...recorded.history.flatMap((item) => [item.status, item.duration, item.updated, id]),
                        ],
                    });
                }
                await connection.query({
                    sql: `UPDATE ?? SET status = ?, updated = CURRENT_TIMESTAMP, report = ?
                      WHERE run_id = UUID_TO_BIN(?) AND order_num = ?`,
                    values: [
                        this.testsTable,
                        recorded.report.status,
                        JSON.stringify(recorded.report),
                        runId,
                        test.order,
                    ],
                });
            },
            { readCommitted: true },
        );
    }

    private async lockTestInfo(connection: PoolConnection, testId: string): Promise<TestInfo> {
        const id = (await this.findTestInfoId(connection, testId)) ?? (await this.insertTestInfo(connection, testId));
        const [[testInfo]] = await connection.query<TestInfo[]>({
            sql: `SELECT id, ema FROM ?? WHERE id = ? FOR UPDATE`,
            values: [this.testInfoTable, id],
        });
        return testInfo;
    }

    private async findTestInfoId(connection: PoolConnection, testId: string): Promise<number | undefined> {
        const [[testInfo]] = await connection.query<TestInfo[]>({
            sql: `SELECT id FROM ?? WHERE name = ?`,
            values: [this.testInfoTable, testId],
        });
        return testInfo?.id;
    }

    private async insertTestInfo(connection: PoolConnection, testId: string): Promise<number> {
        await connection.query({
            sql: `INSERT IGNORE INTO ?? (name, ema) VALUES (?, 0)`,
            values: [this.testInfoTable, testId],
        });
        return (await this.findTestInfoId(connection, testId))!;
    }
}
