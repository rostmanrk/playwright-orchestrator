import { EMPTY_TEST_HISTORY } from '@playwright-orchestrator/core';
import type { Adapter, RecordResult, TestItem, TestRun, TestRunReport } from '@playwright-orchestrator/core';
import { injectable, inject } from 'inversify';
import type { CreateArgs } from './create-args.js';
import { readFile } from 'node:fs/promises';
import { readClaimedTests, withLock, writeFileAtomic } from './file-utils.js';
import { FILE_CONFIG } from './symbols.js';
import {
    getRunConfigPath,
    getHistoryRunPath,
    getResultsRunPath,
    getClaimedRunPath,
    getRunIdFilePath,
} from './file-paths.js';
import { ResultTestItem, TestHistoryItem } from './types.js';

@injectable()
export class FileAdapter implements Adapter {
    private readonly dir: string;

    constructor(@inject(FILE_CONFIG) createArgs: CreateArgs) {
        this.dir = createArgs.directory;
    }

    async getReportData(runId: string): Promise<TestRunReport> {
        const configFile = getRunConfigPath(this.dir, runId);
        const resultsFile = getResultsRunPath(this.dir, runId);
        const { config, shards } = await withLock(
            configFile,
            async () => JSON.parse(await readFile(configFile, 'utf-8')) as TestRun,
        );
        const results = await withLock(
            resultsFile,
            async () => JSON.parse(await readFile(resultsFile, 'utf-8')) as ResultTestItem[],
        );
        return { runId, config, shards, tests: results.map(({ report }) => report) };
    }

    async recordTestResult(runId: string, test: TestItem, record: RecordResult): Promise<void> {
        const historyFile = getHistoryRunPath(this.dir);
        const { report } = await withLock(historyFile, async () => {
            const histories = JSON.parse(await readFile(historyFile, 'utf-8')) as Record<string, TestHistoryItem>;
            const stored = histories[test.testId] ?? { ...EMPTY_TEST_HISTORY, created: Date.now() };
            const recorded = record(stored);
            histories[test.testId] = { created: stored.created, ema: recorded.ema, history: recorded.history };
            await writeFileAtomic(historyFile, JSON.stringify(histories, null, 2));
            return recorded;
        });
        const resultsFile = getResultsRunPath(this.dir, runId);
        await withLock(resultsFile, async () => {
            const results = JSON.parse(await readFile(resultsFile, 'utf-8')) as ResultTestItem[];
            const otherResults = results.filter((result) => result.testId !== test.testId);
            otherResults.push({ ...test, report });
            await writeFileAtomic(resultsFile, JSON.stringify(otherResults, null, 2));
        });
        // Takes the queue lock; no other lock is held here
        const claimedFile = getClaimedRunPath(this.dir, runId);
        await withLock(getRunIdFilePath(this.dir, runId), async () => {
            const claimed = await readClaimedTests(claimedFile);
            delete claimed[test.testId];
            await writeFileAtomic(claimedFile, JSON.stringify(claimed, null, 2));
        });
    }
}
