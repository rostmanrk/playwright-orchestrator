import { injectable, inject, injectFromBase } from 'inversify';
import { BaseTestRunCreator, TestStatus } from '@playwright-orchestrator/core';
import type { TestItem, TestSortItem, TestRun } from '@playwright-orchestrator/core';
import { FileStore } from './file-store.js';
import { FILE_STORE } from './symbols.js';

@injectable()
@injectFromBase({ extendProperties: true, extendConstructorArguments: false })
export class FileTestRunCreator extends BaseTestRunCreator {
    constructor(@inject(FILE_STORE) private readonly store: FileStore) {
        super();
    }

    override get reverseSortOrder(): boolean {
        return true;
    }

    async loadTestInfos(tests: TestItem[]): Promise<Map<string, TestSortItem>> {
        const histories = await this.store.withHistory(async (history) => {
            const histories = await history.read();
            const missing = tests.filter((test) => !histories[test.testId]);
            if (missing.length === 0) return histories;
            for (const test of missing) {
                histories[test.testId] = { ema: 0, created: Date.now(), history: [] };
            }
            await history.write(histories);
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
        await this.store.createRun(runId, testRun, tests);
    }
}
