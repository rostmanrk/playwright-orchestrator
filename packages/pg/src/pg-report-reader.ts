import type { ReportReader, TestRunReport } from '@playwright-orchestrator/core';
import { injectable, inject } from 'inversify';
import type { CreateArgs } from './create-args.js';
import { PgPool } from './pg-pool.js';
import pg from 'pg';
import { PG_CONFIG, PG_POOL } from './symbols.js';

@injectable()
export class PgReportReader implements ReportReader {
    private readonly configTable: string;
    private readonly testsTable: string;

    constructor(
        @inject(PG_CONFIG) { tableNamePrefix }: CreateArgs,
        @inject(PG_POOL) private readonly pool: PgPool,
    ) {
        this.configTable = pg.escapeIdentifier(`${tableNamePrefix}_test_runs`);
        this.testsTable = pg.escapeIdentifier(`${tableNamePrefix}_tests`);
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
}
