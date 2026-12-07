import { EMPTY_TEST_HISTORY } from '@playwright-orchestrator/core';
import type { Adapter, RecordedResult, RecordResult, TestItem, TestRunReport } from '@playwright-orchestrator/core';
import { injectable, inject } from 'inversify';
import { MongoServerError } from 'mongodb';
import type { CreateArgs } from './create-args.js';
import { MongoConnection } from './mongo-connection.js';
import { TestDocument, TestInfoDocument, TestRunDocument } from './types.js';
import { MONGO_CONFIG, MONGO_CONNECTION } from './symbols.js';
import { generateTestId, generateRunId } from './helpers.js';

const MAX_ORDER = 0b1111111111111111;
const MAX_RECORD_ATTEMPTS = 10;
const DUPLICATE_KEY = 11000;

@injectable()
export class MongoDbAdapter implements Adapter {
    private readonly runsCollection: string;
    private readonly testsCollection: string;
    private readonly testsInfoCollection: string;
    private readonly connection: MongoConnection;

    constructor(
        @inject(MONGO_CONFIG) { collectionNamePrefix }: CreateArgs,
        @inject(MONGO_CONNECTION) connection: MongoConnection,
    ) {
        this.connection = connection;
        this.runsCollection = `${collectionNamePrefix}_test_runs`;
        this.testsCollection = `${collectionNamePrefix}_tests`;
        this.testsInfoCollection = `${collectionNamePrefix}_tests_info`;
    }

    async getReportData(runId: string): Promise<TestRunReport> {
        const run = await this.runs.findOne({ _id: generateRunId(runId) });
        if (!run) {
            throw new Error(`Run ${runId} not found`);
        }
        const { config, shards } = run;
        const tests = await this.tests
            .find({
                _id: { $gte: generateTestId(runId, 0), $lt: generateTestId(runId, MAX_ORDER) },
                report: { $exists: true },
            })
            .toArray();
        return { runId, config, shards, tests: tests.map(({ report }) => report!) };
    }

    async recordTestResult(runId: string, test: TestItem, record: RecordResult): Promise<void> {
        const { report } = await this.recordTestHistory(test.testId, record);
        await this.tests.updateOne(
            { _id: generateTestId(runId, test.order) },
            { $set: { status: report.status, updated: new Date(), report } },
            { ignoreUndefined: true },
        );
    }

    /** Compare-and-set on `version`, retried while another run writes the same test history */
    private async recordTestHistory(testId: string, record: RecordResult): Promise<RecordedResult> {
        for (let attempt = 1; ; attempt++) {
            const stored = await this.testInfo.findOne({ _id: testId });
            const recorded = record(
                stored
                    ? {
                          ema: stored.ema,
                          history: stored.history.map((item) => ({ ...item, updated: item.updated.getTime() })),
                      }
                    : EMPTY_TEST_HISTORY,
            );
            const history = recorded.history.map((item) => ({ ...item, updated: new Date(item.updated) }));
            if (await this.writeTestHistory(testId, stored, recorded.ema, history)) return recorded;
            if (attempt >= MAX_RECORD_ATTEMPTS) throw new Error(`Test history of ${testId} kept changing`);
        }
    }

    private async writeTestHistory(
        testId: string,
        stored: TestInfoDocument | null,
        ema: number,
        history: TestInfoDocument['history'],
    ): Promise<boolean> {
        if (!stored) {
            try {
                await this.testInfo.insertOne({ _id: testId, create: new Date(), ema, history, version: 1 });
                return true;
            } catch (error) {
                if (error instanceof MongoServerError && error.code === DUPLICATE_KEY) return false;
                throw error;
            }
        }
        const { matchedCount } = await this.testInfo.updateOne(
            { _id: testId, version: stored.version ?? { $exists: false } },
            { $set: { ema, history }, $inc: { version: 1 } },
        );
        return matchedCount === 1;
    }

    private get runs() {
        return this.connection.db.collection<TestRunDocument>(this.runsCollection);
    }

    private get tests() {
        return this.connection.db.collection<TestDocument>(this.testsCollection);
    }

    private get testInfo() {
        return this.connection.db.collection<TestInfoDocument>(this.testsInfoCollection);
    }
}
