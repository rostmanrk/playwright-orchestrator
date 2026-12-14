import { injectable, inject } from 'inversify';
import type { RecordResult, ShardHandler, TestRunContext, TestShard } from '@playwright-orchestrator/core';
import { getAliveUntil, getDeadShardIds, RunStatus, SYMBOLS, TestStatus } from '@playwright-orchestrator/core';
import type { TestItem, TestRunConfig } from '@playwright-orchestrator/core';
import type { CreateArgs } from './create-args.js';
import { MySQLPool } from './mysql-pool.js';
import { PoolConnection, RowDataPacket } from 'mysql2/promise';
import { MYSQL_CONFIG, MYSQL_POOL } from './symbols.js';

interface Test extends RowDataPacket {
    order_num: number;
    timeout: number;
    ema: number;
    test_id: string;
    meta: TestItem['meta'];
}

interface Run extends RowDataPacket {
    id: number;
    status: number;
    updated: Date;
    config: TestRunConfig;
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
export class MySQLShardHandler implements ShardHandler {
    private readonly configTable: string;
    private readonly testsTable: string;
    private readonly testInfoTable: string;
    private readonly testInfoHistoryTable: string;

    constructor(
        @inject(MYSQL_CONFIG) { tableNamePrefix }: CreateArgs,
        @inject(MYSQL_POOL) private readonly pool: MySQLPool,
        @inject(SYMBOLS.RunContext) private readonly runContext: TestRunContext,
    ) {
        this.configTable = `${tableNamePrefix}_test_runs`;
        this.testsTable = `${tableNamePrefix}_tests`;
        this.testInfoTable = `${tableNamePrefix}_tests_info`;
        this.testInfoHistoryTable = `${tableNamePrefix}_tests_info_history`;
    }

    async claimNextTest(project?: string): Promise<TestItem | undefined> {
        const { runId } = this.runContext;
        const projectFilter = project ? `AND JSON_CONTAINS(JSON_EXTRACT(meta, '$.projects'), JSON_QUOTE(?))` : '';
        const filterParams = project ? [project] : [];
        return this.pool.transaction(async (connection) => {
            const [result] = await connection.query<Test[][]>(
                `SET @order_num = (SELECT order_num FROM ??
                    WHERE run_id = UUID_TO_BIN(?) AND status = ? ${projectFilter}
                    ORDER BY order_num
                    LIMIT 1
                    FOR UPDATE SKIP LOCKED);
                UPDATE ??
                SET status = ?, updated = CURRENT_TIMESTAMP, meta = JSON_SET(meta, '$.shardId', ?)
                WHERE run_id = UUID_TO_BIN(?) AND order_num = @order_num;
                UPDATE ??
                SET config = JSON_SET(
                    config,
                    '$.remainingCount', COALESCE(config->>'$.remainingCount', 1) - IF(@order_num IS NOT NULL, 1, 0),
                    '$.remainingTime', COALESCE(config->>'$.remainingTime', 0) - COALESCE(
                        (SELECT ema FROM ?? WHERE run_id = UUID_TO_BIN(?) AND order_num = @order_num LIMIT 1), 0
                    )
                )
                WHERE id = UUID_TO_BIN(?);
                SELECT * FROM ??
                WHERE run_id = UUID_TO_BIN(?) AND order_num = @order_num`,
                [
                    this.testsTable,
                    runId,
                    TestStatus.Ready,
                    ...filterParams,
                    this.testsTable,
                    TestStatus.Ongoing,
                    this.runContext.shardId,
                    runId,
                    this.configTable,
                    this.testsTable,
                    runId,
                    runId,
                    this.testsTable,
                    runId,
                ],
            );
            if (result[3].length === 0) return undefined;
            const { timeout, ema, order_num, test_id, meta } = result[3][0];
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
        const shardPath = `$."${shardId}"`;
        return this.pool.transaction(async (connection) => {
            let [result] = await connection.query<Run[]>(`SELECT * FROM ?? WHERE id = UUID_TO_BIN(?) FOR UPDATE`, [
                this.configTable,
                runId,
            ]);
            if (result.length === 0) {
                throw new Error(`Run ${runId} not found`);
            }
            const { status: statusBefore, shards } = result[0];
            if (statusBefore === RunStatus.Finished) {
                await connection.query({
                    sql: `UPDATE ?? SET status = ?, updated = CURRENT_TIMESTAMP
                        WHERE run_id = UUID_TO_BIN(?) AND status = ? AND meta->>'$.shardId' IN (?)`,
                    values: [
                        this.testsTable,
                        TestStatus.Ready,
                        runId,
                        TestStatus.Ongoing,
                        getDeadShardIds(shards, shardId),
                    ],
                });
            }
            if (statusBefore === RunStatus.Created || statusBefore === RunStatus.Finished) {
                await connection.query({
                    sql: `UPDATE ?? SET status = ? WHERE run_id = UUID_TO_BIN(?) AND status = ?`,
                    values: [this.testsTable, TestStatus.Ready, runId, TestStatus.Failed],
                });
                await connection.query({
                    sql: `UPDATE ?? SET updated = CURRENT_TIMESTAMP, status = CASE WHEN status = ? THEN ? ELSE ? END WHERE id = UUID_TO_BIN(?)`,
                    values: [this.configTable, RunStatus.Created, RunStatus.Run, RunStatus.RepeatRun, runId],
                });
                if (statusBefore === RunStatus.Finished) {
                    await connection.query({
                        sql: `UPDATE ?? SET config = JSON_SET(config,
                            '$.remainingCount', (SELECT COUNT(*) FROM ?? WHERE run_id = UUID_TO_BIN(?) AND status = ?),
                            '$.remainingTime', (SELECT COALESCE(SUM(ema), 0) FROM ?? WHERE run_id = UUID_TO_BIN(?) AND status = ?)
                        ) WHERE id = UUID_TO_BIN(?)`,
                        values: [
                            this.configTable,
                            this.testsTable,
                            runId,
                            TestStatus.Ready,
                            this.testsTable,
                            runId,
                            TestStatus.Ready,
                            runId,
                        ],
                    });
                }
            }
            await connection.query({
                sql: `UPDATE ??
                    SET shards = JSON_SET(shards, ?, JSON_OBJECT('shardId', ?, 'started', ROUND(UNIX_TIMESTAMP(NOW(3)) * 1000)))
                    WHERE id = UUID_TO_BIN(?) AND JSON_EXTRACT(shards, ?) IS NULL`,
                values: [this.configTable, shardPath, shardId, runId, shardPath],
            });
            await connection.query({
                sql: `UPDATE ?? SET shards = JSON_SET(shards, ?, ?) WHERE id = UUID_TO_BIN(?)`,
                values: [
                    this.configTable,
                    `${shardPath}.aliveUntil`,
                    getAliveUntil(this.runContext.heartbeatTimeout),
                    runId,
                ],
            });
            [result] = await connection.query<Run[]>(`SELECT * FROM ?? WHERE id = UUID_TO_BIN(?)`, [
                this.configTable,
                runId,
            ]);
            return result[0].config;
        });
    }

    async heartbeat(): Promise<void> {
        const { runId, shardId, heartbeatTimeout } = this.runContext;
        await this.pool.query({
            sql: `UPDATE ?? SET shards = JSON_SET(shards, ?, ?) WHERE id = UUID_TO_BIN(?)`,
            values: [this.configTable, `$."${shardId}".aliveUntil`, getAliveUntil(heartbeatTimeout), runId],
        });
    }

    async finishShard(): Promise<void> {
        const { runId, shardId } = this.runContext;
        const shardFinishedPath = `$."${shardId}".finished`;
        await this.pool.query(
            `UPDATE ??
                SET status = ?, updated = CURRENT_TIMESTAMP,
                shards = IF(JSON_EXTRACT(COALESCE(shards, JSON_OBJECT()), ?) IS NULL,
                    JSON_SET(shards, ?, ROUND(UNIX_TIMESTAMP(NOW(3)) * 1000)),
                    shards)
                WHERE id = UUID_TO_BIN(?)`,
            [this.configTable, RunStatus.Finished, shardFinishedPath, shardFinishedPath, runId],
        );
    }

    async getRemainingCounters(): Promise<{ remainingCount: number; remainingTime: number }> {
        const { runId } = this.runContext;
        const [rows] = await this.pool.query<Run[]>({
            sql: `SELECT config FROM ?? WHERE id = UUID_TO_BIN(?)`,
            values: [this.configTable, runId],
        });
        if (!rows.length) return { remainingCount: 0, remainingTime: 0 };
        return {
            remainingCount: Math.max(0, rows[0].config.remainingCount ?? 0),
            remainingTime: Math.max(0, rows[0].config.remainingTime ?? 0),
        };
    }

    async recordTestResult(test: TestItem, record: RecordResult): Promise<void> {
        const { runId } = this.runContext;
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
