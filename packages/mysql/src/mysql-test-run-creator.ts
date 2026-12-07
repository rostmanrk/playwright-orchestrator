import { injectable, inject, injectFromBase } from 'inversify';
import { BaseTestRunCreator, TestStatus } from '@playwright-orchestrator/core';
import type { TestItem, TestRun, TestSortItem } from '@playwright-orchestrator/core';
import type { CreateArgs } from './create-args.js';
import { MySQLPool } from './mysql-pool.js';
import { Pool, RowDataPacket, ResultSetHeader } from 'mysql2/promise';
import { MYSQL_CONFIG, MYSQL_POOL } from './symbols.js';
import { withDeadlockRetry } from './deadlock-retry.js';

const INSERT_CHUNK_SIZE = 500;

interface TestInfo extends RowDataPacket {
    name: string;
    ema: number;
    fails: number;
}

@injectable()
@injectFromBase({ extendProperties: true, extendConstructorArguments: false })
export class MySQLTestRunCreator extends BaseTestRunCreator {
    private readonly configTable: string;
    private readonly testsTable: string;
    private readonly testInfoTable: string;
    private readonly testInfoHistoryTable: string;
    private readonly pool: Pool;

    constructor(@inject(MYSQL_CONFIG) { tableNamePrefix }: CreateArgs, @inject(MYSQL_POOL) mysqlPool: MySQLPool) {
        super();
        this.pool = mysqlPool.pool;
        this.configTable = `${tableNamePrefix}_test_runs`;
        this.testsTable = `${tableNamePrefix}_tests`;
        this.testInfoTable = `${tableNamePrefix}_tests_info`;
        this.testInfoHistoryTable = `${tableNamePrefix}_tests_info_history`;
    }

    async loadTestInfos(tests: TestItem[]): Promise<Map<string, TestSortItem>> {
        const testInfoMap = new Map<string, TestSortItem>();
        if (!tests.length) return testInfoMap;
        const names = [...new Set(tests.map((t) => t.testId))];
        await withDeadlockRetry(() => this.insertMissingTestInfos(names));
        const [rows] = await this.pool.query<TestInfo[]>({
            sql: `SELECT name, ema, (
                    SELECT COUNT(*) FROM ?? WHERE status = ? AND test_info_id = info.id
                ) AS fails
                FROM ?? info WHERE name IN (?)`,
            values: [this.testInfoHistoryTable, TestStatus.Failed, this.testInfoTable, names],
        });
        for (const { name, ema, fails } of rows) {
            testInfoMap.set(name, { ema, fails: +fails });
        }
        return testInfoMap;
    }

    /** Sorted, at READ COMMITTED, so parallel creates wait for each other instead of deadlocking on gap locks */
    private async insertMissingTestInfos(names: string[]): Promise<void> {
        const [existing] = await this.pool.query<TestInfo[]>({
            sql: `SELECT name FROM ?? WHERE name IN (?)`,
            values: [this.testInfoTable, names],
        });
        const existingNames = new Set(existing.map(({ name }) => name));
        const missing = names.filter((name) => !existingNames.has(name)).sort();
        if (!missing.length) return;
        const connection = await this.pool.getConnection();
        try {
            for (let start = 0; start < missing.length; start += INSERT_CHUNK_SIZE) {
                const chunk = missing.slice(start, start + INSERT_CHUNK_SIZE);
                await connection.query('SET TRANSACTION ISOLATION LEVEL READ COMMITTED');
                await connection.query({
                    sql: `INSERT IGNORE INTO ?? (name, ema) VALUES ${chunk.map(() => '(?, 0)').join(', ')}`,
                    values: [this.testInfoTable, ...chunk],
                });
            }
        } finally {
            connection.release();
        }
    }

    async saveRunData(runId: string, testRun: TestRun, tests: TestItem[]): Promise<void> {
        testRun.config.remainingCount = tests.length;
        testRun.config.remainingTime = tests.reduce((sum, t) => sum + t.ema, 0);
        const testValues = tests.map(({ order, timeout, ema, testId, meta }) => {
            return [runId, order, timeout, ema, testId, JSON.stringify(meta)];
        });

        const statements: string[] = [
            `INSERT INTO ?? (id, status, config, shards) VALUES (UUID_TO_BIN(?), ?, ?, '{}')`,
        ];
        const values: (string | number | object | null | undefined)[] = [
            this.configTable,
            runId,
            testRun.status,
            JSON.stringify(testRun.config),
        ];
        if (testValues.length) {
            statements.push(
                `INSERT INTO ?? (run_id, order_num, timeout, ema, test_id, meta) VALUES ${testValues
                    .map(() => '(UUID_TO_BIN(?), ?, ?, ?, ?, ?)')
                    .join(', ')}`,
            );
            values.push(this.testsTable, ...testValues.flatMap((v) => v));
        }
        await this.pool.query<ResultSetHeader>({
            sql: `
            ${statements.join(';\n')};`,
            values,
        });
    }
}
