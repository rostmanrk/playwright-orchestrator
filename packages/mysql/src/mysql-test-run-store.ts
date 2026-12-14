import { injectable, inject } from 'inversify';
import { TestStatus } from '@playwright-orchestrator/core';
import type { TestItem, TestRun, TestRunStore, TestSortItem } from '@playwright-orchestrator/core';
import type { CreateArgs } from './create-args.js';
import { MySQLPool } from './mysql-pool.js';
import { RowDataPacket, ResultSetHeader } from 'mysql2/promise';
import { MYSQL_CONFIG, MYSQL_POOL } from './symbols.js';

const INSERT_CHUNK_SIZE = 500;

interface TestInfo extends RowDataPacket {
    name: string;
    ema: number;
    fails: number;
}

@injectable()
export class MySQLTestRunStore implements TestRunStore {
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

    async loadTestHistories(tests: TestItem[]): Promise<Map<string, TestSortItem>> {
        const testHistories = new Map<string, TestSortItem>();
        if (!tests.length) return testHistories;
        const names = [...new Set(tests.map((t) => t.testId))];
        await this.insertMissingTestInfos(names);
        const [rows] = await this.pool.query<TestInfo[]>({
            sql: `SELECT name, ema, (
                    SELECT COUNT(*) FROM ?? WHERE status = ? AND test_info_id = info.id
                ) AS fails
                FROM ?? info WHERE name IN (?)`,
            values: [this.testInfoHistoryTable, TestStatus.Failed, this.testInfoTable, names],
        });
        for (const { name, ema, fails } of rows) {
            testHistories.set(name, { ema, fails: +fails });
        }
        return testHistories;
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
        for (let start = 0; start < missing.length; start += INSERT_CHUNK_SIZE) {
            const chunk = missing.slice(start, start + INSERT_CHUNK_SIZE);
            await this.pool.transaction(
                async (connection) => {
                    await connection.query({
                        sql: `INSERT IGNORE INTO ?? (name, ema) VALUES ${chunk.map(() => '(?, 0)').join(', ')}`,
                        values: [this.testInfoTable, ...chunk],
                    });
                },
                { readCommitted: true },
            );
        }
    }

    async saveRun(runId: string, testRun: TestRun, tests: TestItem[]): Promise<void> {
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
