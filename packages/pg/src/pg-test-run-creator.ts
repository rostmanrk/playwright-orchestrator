import { injectable, inject, injectFromBase } from 'inversify';
import { BaseTestRunCreator, RunStatus, TestStatus } from '@playwright-orchestrator/core';
import type { TestItem, TestRun, TestSortItem } from '@playwright-orchestrator/core';
import type { CreateArgs } from './create-args.js';
import { PgPool } from './pg-pool.js';
import pg from 'pg';
import { PG_CONFIG, PG_POOL } from './symbols.js';
import { insertMissingTestInfos } from './test-info-inserts.js';

@injectable()
@injectFromBase({ extendProperties: true, extendConstructorArguments: false })
export class PgTestRunCreator extends BaseTestRunCreator {
    private readonly configTable: string;
    private readonly testsTable: string;
    private readonly testInfoTable: string;
    private readonly testInfoHistoryTable: string;
    private readonly pool: pg.Pool;

    constructor(@inject(PG_CONFIG) { tableNamePrefix }: CreateArgs, @inject(PG_POOL) pgPool: PgPool) {
        super();
        this.pool = pgPool.pool;
        this.configTable = pg.escapeIdentifier(`${tableNamePrefix}_test_runs`);
        this.testsTable = pg.escapeIdentifier(`${tableNamePrefix}_tests`);
        this.testInfoTable = pg.escapeIdentifier(`${tableNamePrefix}_test_info`);
        this.testInfoHistoryTable = pg.escapeIdentifier(`${tableNamePrefix}_test_info_history`);
    }

    async loadTestInfos(tests: TestItem[]): Promise<Map<string, TestSortItem>> {
        const names = tests.map((t) => t.testId);
        await insertMissingTestInfos(this.pool, this.testInfoTable, names);
        const results = await this.pool.query({
            text: `
            SELECT DISTINCT ON (t.name)
                t.name,
                t.ema,
                COUNT(CASE WHEN h.status = ${TestStatus.Failed} THEN 1 END) as fails
            FROM ${this.testInfoTable} t
            LEFT JOIN ${this.testInfoHistoryTable} h ON h.test_info_id = t.id
            WHERE t.name = ANY($1::TEXT[])
            GROUP BY t.id, t.name, t.ema
            ORDER BY t.name, t.id`,
            values: [names],
        });
        const testInfo = new Map<string, TestSortItem>();
        for (const { name, ema, fails } of results.rows) {
            testInfo.set(name, { ema, fails: +fails });
        }
        return testInfo;
    }

    async saveRunData(runId: string, run: TestRun, tests: TestItem[]): Promise<void> {
        const client = await this.pool.connect();
        try {
            await client.query('BEGIN');
            run.config.remainingCount = tests.length;
            run.config.remainingTime = tests.reduce((sum, t) => sum + t.ema, 0);
            await client.query({
                text: `INSERT INTO ${this.configTable} (id, status, config, shards) VALUES ($1, $2, $3, '{}')`,
                values: [runId, RunStatus.Created, JSON.stringify(run.config)],
            });
            if (tests.length > 0) {
                const fields = ['order_num', 'timeout', 'ema', 'test_id', 'meta'];
                await client.query({
                    text: `INSERT INTO ${this.testsTable} (run_id, ${fields.join(', ')}) VALUES ${tests
                        .map((_, i) => {
                            const len = fields.length;
                            const values = fields.map((_, j) => `$${i * len + j + 2}`).join(', ');
                            return `($1, ${values})`;
                        })
                        .join(', ')}`,
                    values: [
                        runId,
                        ...tests.flatMap(({ order, timeout, ema, testId, meta }) => {
                            return [order, timeout, ema, testId, JSON.stringify(meta)];
                        }),
                    ],
                });
            }
            await client.query('COMMIT');
        } catch (e) {
            await client.query('ROLLBACK');
            throw e;
        } finally {
            client.release();
        }
    }
}
