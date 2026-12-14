import { injectable, inject } from 'inversify';
import { TestStatus } from '@playwright-orchestrator/core';
import type { TestItem, TestRun, TestRunStore, TestSortItem } from '@playwright-orchestrator/core';
import type { CreateArgs } from './create-args.js';
import { MongoConnection } from './mongo-connection.js';
import type { TestInfoDocument, TestRunDocument } from './types.js';
import { MONGO_CONFIG, MONGO_CONNECTION } from './symbols.js';
import { generateRunId, generateTestId } from './helpers.js';

@injectable()
export class MongoTestRunStore implements TestRunStore {
    private readonly runsCollection: string;
    private readonly testsCollection: string;
    private readonly testsInfoCollection: string;
    private readonly debug: boolean;
    private readonly connection: MongoConnection;

    constructor(@inject(MONGO_CONFIG) args: CreateArgs, @inject(MONGO_CONNECTION) connection: MongoConnection) {
        this.connection = connection;
        this.runsCollection = `${args.collectionNamePrefix}_test_runs`;
        this.testsCollection = `${args.collectionNamePrefix}_tests`;
        this.testsInfoCollection = `${args.collectionNamePrefix}_tests_info`;
        this.debug = args.debug ?? false;
    }

    async loadTestHistories(tests: TestItem[]): Promise<Map<string, TestSortItem>> {
        const testInfo = this.connection.db.collection<TestInfoDocument>(this.testsInfoCollection);
        const testHistories = new Map<string, TestSortItem>();
        for (const { testId } of tests) {
            if (!testHistories.has(testId)) {
                const item = await testInfo.findOneAndUpdate(
                    { _id: testId },
                    {
                        $setOnInsert: {
                            _id: testId,
                            create: new Date(),
                            ema: 0,
                            history: [],
                        },
                    },
                    { upsert: true, returnDocument: 'after' },
                );
                testHistories.set(testId, {
                    ema: item!.ema,
                    fails: item!.history.filter((h) => h.status === TestStatus.Failed).length,
                });
            }
        }
        return testHistories;
    }

    async saveRun(runId: string, testRun: TestRun, tests: TestItem[]): Promise<void> {
        const now = new Date();
        const run: TestRunDocument = {
            _id: generateRunId(runId),
            ...testRun,
            updated: now,
        };
        await this.connection.db.collection(this.runsCollection).insertOne(run as any);
        if (tests.length === 0) return;
        await (this.connection.db.collection(this.testsCollection) as any).insertMany(
            tests.map(({ order, timeout, ema, testId, meta }) => {
                return {
                    _id: generateTestId(runId, order),
                    testId,
                    timeout,
                    ema,
                    status: TestStatus.Ready,
                    updated: now,
                    meta,
                    ...(this.debug ? { runId, order } : {}),
                };
            }),
        );
    }
}
