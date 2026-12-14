import type { ReportReader, TestReport, TestRunReport, TestShard } from '@playwright-orchestrator/core';
import { injectable, inject } from 'inversify';
import type { CreateArgs } from './create-args.js';
import { MySQLPool } from './mysql-pool.js';
import { RowDataPacket } from 'mysql2/promise';
import { MYSQL_CONFIG, MYSQL_POOL } from './symbols.js';

interface ReportRow extends RowDataPacket {
    report: TestReport;
}

interface Run extends RowDataPacket {
    config: any;
    shards: Record<string, TestShard>;
}

@injectable()
export class MySQLReportReader implements ReportReader {
    private readonly configTable: string;
    private readonly testsTable: string;

    constructor(
        @inject(MYSQL_CONFIG) { tableNamePrefix }: CreateArgs,
        @inject(MYSQL_POOL) private readonly pool: MySQLPool,
    ) {
        this.configTable = `${tableNamePrefix}_test_runs`;
        this.testsTable = `${tableNamePrefix}_tests`;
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
}
