import { EMPTY_TEST_HISTORY } from '@playwright-orchestrator/core';
import type { Adapter, RecordResult, TestItem, TestRunReport } from '@playwright-orchestrator/core';
import { injectable, inject } from 'inversify';
import { FileStore } from './file-store.js';
import { FILE_STORE } from './symbols.js';

@injectable()
export class FileAdapter implements Adapter {
    constructor(@inject(FILE_STORE) private readonly store: FileStore) {}

    async getReportData(runId: string): Promise<TestRunReport> {
        const { config, shards } = await this.store.withRunFiles(runId, ['config'], (files) => files.read('config'));
        const results = await this.store.withRunFiles(runId, ['results'], (files) => files.read('results'));
        return { runId, config, shards, tests: results.map(({ report }) => report) };
    }

    async recordTestResult(runId: string, test: TestItem, record: RecordResult): Promise<void> {
        const { report } = await this.store.withHistory(async (history) => {
            const histories = await history.read();
            const stored = histories[test.testId] ?? { ...EMPTY_TEST_HISTORY, created: Date.now() };
            const recorded = record(stored);
            histories[test.testId] = { created: stored.created, ema: recorded.ema, history: recorded.history };
            await history.write(histories);
            return recorded;
        });
        await this.store.withRunFiles(runId, ['results'], async (files) => {
            const results = await files.read('results');
            const otherResults = results.filter((result) => result.testId !== test.testId);
            otherResults.push({ ...test, report });
            await files.write('results', otherResults);
        });
        // A separate step: the queue lock cannot be taken while holding the results lock
        await this.store.withRunFiles(runId, ['queue'], async (files) => {
            const claimed = await files.read('claimed');
            delete claimed[test.testId];
            await files.write('claimed', claimed);
        });
    }
}
