import { injectable, inject } from 'inversify';
import type { RecordedResult, RecordResult, ShardHandler, TestRunContext } from '@playwright-orchestrator/core';
import {
    EMPTY_TEST_HISTORY,
    getAliveUntil,
    getDeadShardIds,
    RunStatus,
    SYMBOLS,
    TestStatus,
} from '@playwright-orchestrator/core';
import type { TestItem, TestRunConfig } from '@playwright-orchestrator/core';
import { MongoServerError } from 'mongodb';
import type { CreateArgs } from './create-args.js';
import { MongoConnection } from './mongo-connection.js';
import { MONGO_CONFIG, MONGO_CONNECTION } from './symbols.js';
import type { TestDocument, TestInfoDocument, TestRunDocument } from './types.js';
import { generateTestId, generateRunId, parseTestId } from './helpers.js';

const MAX_ORDER = 0b1111111111111111;
const MAX_RECORD_ATTEMPTS = 10;
const DUPLICATE_KEY = 11000;

@injectable()
export class MongoShardHandler implements ShardHandler {
    private readonly runsCollection: string;
    private readonly testsCollection: string;
    private readonly testsInfoCollection: string;
    private readonly connection: MongoConnection;

    constructor(
        @inject(MONGO_CONFIG) { collectionNamePrefix }: CreateArgs,
        @inject(MONGO_CONNECTION) connection: MongoConnection,
        @inject(SYMBOLS.RunContext) private readonly runContext: TestRunContext,
    ) {
        this.connection = connection;
        this.runsCollection = `${collectionNamePrefix}_test_runs`;
        this.testsCollection = `${collectionNamePrefix}_tests`;
        this.testsInfoCollection = `${collectionNamePrefix}_tests_info`;
    }

    async claimNextTest(project?: string): Promise<TestItem | undefined> {
        const { runId } = this.runContext;
        const query = project
            ? { ...this.generateTestIdQuery(runId, TestStatus.Ready), 'meta.projects': project }
            : this.generateTestIdQuery(runId, TestStatus.Ready);
        const result = await this.tests.findOneAndUpdate(query, {
            $set: {
                updated: new Date(),
                status: TestStatus.Ongoing,
                'meta.shardId': this.runContext.shardId,
            },
        });
        if (!result) return undefined;
        const effectiveEma = result.ema;
        await this.runs.updateOne(
            { _id: generateRunId(runId) },
            { $inc: { 'config.remainingCount': -1, 'config.remainingTime': -effectiveEma } },
        );
        const { timeout, ema, testId, meta } = result;
        const { order } = parseTestId(result._id);
        return { timeout, ema, order, testId, meta };
    }

    async startShard(): Promise<TestRunConfig> {
        const { runId, shardId } = this.runContext;
        const now = new Date();
        const nowMs = now.getTime();
        const run = await this.runs.findOneAndUpdate({ _id: generateRunId(runId) }, [
            {
                $set: {
                    status: {
                        $cond: {
                            if: { $in: ['$status', [RunStatus.Created, RunStatus.Run]] },
                            then: RunStatus.Run,
                            else: RunStatus.RepeatRun,
                        },
                    },
                    [`shards.${shardId}`]: {
                        $mergeObjects: [
                            { $ifNull: [`$shards.${shardId}`, { shardId, started: nowMs }] },
                            { aliveUntil: getAliveUntil(this.runContext.heartbeatTimeout) },
                        ],
                    },
                    updated: now,
                },
            },
        ]);
        if (!run) throw new Error(`Run ${runId} not found`);
        const { status: statusBefore } = run;
        if (statusBefore === RunStatus.Finished) {
            await this.tests.updateMany(
                {
                    ...this.generateTestIdQuery(runId, TestStatus.Ongoing),
                    'meta.shardId': { $in: getDeadShardIds(run.shards, shardId) },
                },
                { $set: { status: TestStatus.Ready, updated: now } },
            );
        }
        if (statusBefore === RunStatus.Created || statusBefore === RunStatus.Finished) {
            await this.tests.updateMany(this.generateTestIdQuery(runId, TestStatus.Failed), {
                $set: { status: TestStatus.Ready, updated: now },
            });
            if (statusBefore === RunStatus.Finished) {
                const [agg] = await this.tests
                    .aggregate<{
                        count: number;
                        totalEma: number;
                    }>([
                        { $match: this.generateTestIdQuery(runId, TestStatus.Ready) },
                        { $group: { _id: null, count: { $sum: 1 }, totalEma: { $sum: '$ema' } } },
                    ])
                    .toArray();
                await this.runs.updateOne(
                    { _id: generateRunId(runId) },
                    { $set: { 'config.remainingCount': agg?.count ?? 0, 'config.remainingTime': agg?.totalEma ?? 0 } },
                );
            }
        }
        return run.config;
    }

    async heartbeat(): Promise<void> {
        const { runId, shardId, heartbeatTimeout } = this.runContext;
        await this.runs.updateOne(
            { _id: generateRunId(runId) },
            { $set: { [`shards.${shardId}.aliveUntil`]: getAliveUntil(heartbeatTimeout) } },
        );
    }

    async finishShard(): Promise<void> {
        const { runId, shardId } = this.runContext;
        const now = new Date();
        const nowMs = now.getTime();
        await this.runs.updateOne({ _id: generateRunId(runId) }, [
            {
                $set: {
                    status: RunStatus.Finished,
                    updated: now,
                    [`shards.${shardId}.finished`]: {
                        $ifNull: [`$shards.${shardId}.finished`, nowMs],
                    },
                },
            },
        ]);
    }

    private generateTestIdQuery(runId: string, ...statuses: TestStatus[]) {
        return {
            _id: {
                $gte: generateTestId(runId, 0),
                $lt: generateTestId(runId, MAX_ORDER),
            },
            status: { $in: statuses },
        };
    }

    async getRemainingCounters(): Promise<{ remainingCount: number; remainingTime: number }> {
        const run = await this.runs.findOne(
            { _id: generateRunId(this.runContext.runId) },
            { projection: { 'config.remainingCount': 1, 'config.remainingTime': 1 } },
        );
        return {
            remainingCount: Math.max(0, (run?.config?.remainingCount as number) ?? 0),
            remainingTime: Math.max(0, (run?.config?.remainingTime as number) ?? 0),
        };
    }

    async recordTestResult(test: TestItem, record: RecordResult): Promise<void> {
        const { runId } = this.runContext;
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
