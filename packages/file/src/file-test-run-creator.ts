import { injectable, inject, injectFromBase } from 'inversify';
import { BaseTestRunCreator, TestStatus } from '@playwright-orchestrator/core';
import type { TestItem, TestSortItem, TestRun } from '@playwright-orchestrator/core';
import type { CreateArgs } from './create-args.js';
import { readFile, mkdir } from 'node:fs/promises';
import { createFileIfMissing, withLock, writeFileAtomic } from './file-utils.js';
import { FILE_CONFIG } from './symbols.js';
import {
    getRunIdFilePath,
    getRunConfigPath,
    getHistoryRunPath,
    getResultsRunPath,
    getClaimedRunPath,
} from './file-paths.js';
import { TestHistoryItem } from './types.js';

@injectable()
@injectFromBase({ extendProperties: true, extendConstructorArguments: false })
export class FileTestRunCreator extends BaseTestRunCreator {
    private readonly dir: string;

    constructor(@inject(FILE_CONFIG) createArgs: CreateArgs) {
        super();
        this.dir = createArgs.directory;
    }

    override get reverseSortOrder(): boolean {
        return true;
    }

    async loadTestInfos(tests: TestItem[]): Promise<Map<string, TestSortItem>> {
        await mkdir(this.dir, { recursive: true });
        const historyFile = getHistoryRunPath(this.dir);
        await createFileIfMissing(historyFile, '{}');
        const histories = await withLock(historyFile, async () => {
            const histories = JSON.parse(await readFile(historyFile, 'utf-8')) as Record<string, TestHistoryItem>;
            const missing = tests.filter((test) => !histories[test.testId]);
            if (missing.length === 0) return histories;
            for (const test of missing) {
                histories[test.testId] = { ema: 0, created: Date.now(), history: [] };
            }
            await writeFileAtomic(historyFile, JSON.stringify(histories, null, 2));
            return histories;
        });
        return new Map(
            Object.entries(histories).map(([testId, { ema, history }]) => [
                testId,
                { ema, fails: history.filter((h) => h.status === TestStatus.Failed).length },
            ]),
        );
    }

    async saveRunData(runId: string, testRun: TestRun, tests: TestItem[]): Promise<void> {
        testRun.config.remainingCount = tests.length;
        testRun.config.remainingTime = tests.reduce((sum, t) => sum + t.ema, 0);
        await writeFileAtomic(getRunConfigPath(this.dir, runId), JSON.stringify(testRun, null, 2));
        await writeFileAtomic(getRunIdFilePath(this.dir, runId), JSON.stringify(tests, null, 2));
        await writeFileAtomic(getResultsRunPath(this.dir, runId), '[]');
        await writeFileAtomic(getClaimedRunPath(this.dir, runId), '{}');
    }
}
