import type { ReportReader, TestRunReport } from '@playwright-orchestrator/core';
import { injectable, inject } from 'inversify';
import { FileStore } from './file-store.js';
import { FILE_STORE } from './symbols.js';

@injectable()
export class FileReportReader implements ReportReader {
    constructor(@inject(FILE_STORE) private readonly store: FileStore) {}

    async getReportData(runId: string): Promise<TestRunReport> {
        const { config, shards } = await this.store.withRunFiles(runId, ['config'], (files) => files.read('config'));
        const results = await this.store.withRunFiles(runId, ['results'], (files) => files.read('results'));
        return { runId, config, shards, tests: results.map(({ report }) => report) };
    }
}
