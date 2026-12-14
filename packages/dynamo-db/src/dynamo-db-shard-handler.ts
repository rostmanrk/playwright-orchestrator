import { injectable, inject } from 'inversify';
import type { RecordResult, ShardHandler, TestHistory, TestRun, TestRunContext } from '@playwright-orchestrator/core';
import {
    EMPTY_TEST_HISTORY,
    getAliveUntil,
    getDeadShardIds,
    RunStatus,
    SYMBOLS,
    TestStatus,
} from '@playwright-orchestrator/core';
import type { TestItem, TestRunConfig } from '@playwright-orchestrator/core';
import type { CreateArgs } from './create-args.js';
import { DynamoDbConnection } from './dynamo-db-connection.js';
import {
    PutCommand,
    QueryCommand,
    DeleteCommand,
    GetCommand,
    UpdateCommand,
    QueryCommandInput,
    TransactWriteCommand,
} from '@aws-sdk/lib-dynamodb';
import type { TransactWriteCommandInput } from '@aws-sdk/lib-dynamodb';
import { ConditionalCheckFailedException, TransactionCanceledException } from '@aws-sdk/client-dynamodb';
import { mapDbToTestItem, mapTestItemToDb, getTtl, mapDbToTestRun } from './helpers.js';
import { Fields, OFFSET_STEP, StatusOffset } from './constants.js';
import type { TestInfoItem, TestItemDb, TestRunDb } from './types.js';
import { DYNAMO_CONFIG, DYNAMO_CONNECTION } from './symbols.js';

const MAX_RECORD_ATTEMPTS = 6;

type TransactItem = NonNullable<TransactWriteCommandInput['TransactItems']>[number];

@injectable()
export class DynamoDbShardHandler implements ShardHandler {
    private readonly testsTableName: string;
    private readonly ttl: number;
    private readonly connection: DynamoDbConnection;

    constructor(
        @inject(DYNAMO_CONFIG) createArgs: CreateArgs,
        @inject(DYNAMO_CONNECTION) connection: DynamoDbConnection,
        @inject(SYMBOLS.RunContext) private readonly runContext: TestRunContext,
    ) {
        this.connection = connection;
        this.testsTableName = `${createArgs.tableNamePrefix}-tests`;
        this.ttl = createArgs.ttl * 24 * 60 * 60;
    }

    async startShard(): Promise<TestRunConfig> {
        const { runId, shardId } = this.runContext;
        const testRun = mapDbToTestRun(await this.getTestRun(runId));

        let status = testRun.status;
        if (status === RunStatus.Created || status === RunStatus.Finished) {
            const isRepeat = status === RunStatus.Finished;
            const nextStatus = isRepeat ? RunStatus.RepeatRun : RunStatus.Run;
            const won = await this.tryTransitionStatus(runId, status, nextStatus);
            if (won && isRepeat) {
                const failed = await this.updateFailedTests(runId);
                const abandoned = await this.requeueAbandonedTests(runId, testRun);
                const count = failed.count + abandoned.count;
                const totalEma = failed.totalEma + abandoned.totalEma;
                await this.connection.docClient.send(
                    new UpdateCommand({
                        TableName: this.testsTableName,
                        Key: { [Fields.Id]: runId, [Fields.Order]: 0 },
                        // The counters still hold the tests never claimed, so the requeued tests are added to them
                        UpdateExpression:
                            'SET #cfg.#rc = if_not_exists(#cfg.#rc, :zero) + :rc, #cfg.#rt = if_not_exists(#cfg.#rt, :zero) + :rt',
                        ExpressionAttributeNames: {
                            '#cfg': Fields.Config,
                            '#rc': 'remainingCount',
                            '#rt': 'remainingTime',
                        },
                        ExpressionAttributeValues: { ':zero': 0, ':rc': count, ':rt': totalEma },
                    }),
                );
            }
            status = nextStatus;
        }
        await this.updateTestRun(
            status,
            `#shards.#shardId = if_not_exists(#shards.#shardId, :shard)`,
            { '#shards': Fields.Shards, '#shardId': shardId },
            { ':shard': { shardId, started: Date.now() } },
        );
        // Separate update: DynamoDB rejects setting a map and a field inside it in one expression
        await this.heartbeat();
        return testRun.config;
    }

    async finishShard(): Promise<void> {
        const { shardId } = this.runContext;
        await this.updateTestRun(
            RunStatus.Finished,
            `#shards.#shardId.finished = if_not_exists(#shards.#shardId.finished, :finished)`,
            { '#shards': Fields.Shards, '#shardId': shardId },
            { ':finished': Date.now() },
        );
    }

    async claimNextTest(project?: string): Promise<TestItem | undefined> {
        return await this.getNextTestByStatus(this.runContext.runId, StatusOffset.Pending, project);
    }

    async heartbeat(): Promise<void> {
        const { runId, shardId, heartbeatTimeout } = this.runContext;
        await this.connection.docClient.send(
            new UpdateCommand({
                TableName: this.testsTableName,
                Key: { [Fields.Id]: runId, [Fields.Order]: 0 },
                UpdateExpression: 'SET #shards.#shardId.#aliveUntil = :aliveUntil',
                ExpressionAttributeNames: {
                    '#shards': Fields.Shards,
                    '#shardId': shardId,
                    '#aliveUntil': 'aliveUntil',
                },
                ExpressionAttributeValues: { ':aliveUntil': getAliveUntil(heartbeatTimeout) },
            }),
        );
    }

    private async getTestRun(runId: string): Promise<TestRunDb> {
        const configRequest = await this.connection.docClient.send(
            new GetCommand({
                TableName: this.testsTableName,
                Key: { [Fields.Id]: runId, [Fields.Order]: 0 },
            }),
        );
        if (!configRequest.Item) throw new Error(`Run ${runId} not found.`);
        return configRequest.Item as TestRunDb;
    }

    private async updateTestRun(
        runStatus: RunStatus,
        updateExpression: string,
        expressionAttributeNames: Record<string, string>,
        expressionAttributeValues: Record<string, unknown>,
    ): Promise<void> {
        const { runId } = this.runContext;
        await this.connection.docClient.send(
            new UpdateCommand({
                TableName: this.testsTableName,
                Key: { [Fields.Id]: runId, [Fields.Order]: 0 },
                UpdateExpression: `SET #updated = :updated, #status = :status, ${updateExpression}`,
                ExpressionAttributeNames: {
                    '#updated': Fields.Updated,
                    '#status': Fields.Status,
                    ...expressionAttributeNames,
                },
                ExpressionAttributeValues: {
                    ':updated': Date.now(),
                    ':status': runStatus,
                    ...expressionAttributeValues,
                },
            }),
        );
    }

    private async tryTransitionStatus(runId: string, from: RunStatus, to: RunStatus): Promise<boolean> {
        try {
            await this.connection.docClient.send(
                new UpdateCommand({
                    TableName: this.testsTableName,
                    Key: { [Fields.Id]: runId, [Fields.Order]: 0 },
                    UpdateExpression: 'SET #status = :to, #updated = :updated',
                    ConditionExpression: '#status = :from',
                    ExpressionAttributeNames: { '#status': Fields.Status, '#updated': Fields.Updated },
                    ExpressionAttributeValues: { ':from': from, ':to': to, ':updated': Date.now() },
                }),
            );
            return true;
        } catch (e) {
            if (e instanceof ConditionalCheckFailedException) return false;
            throw e;
        }
    }

    /** A pending test is claimed: moved to the running range until its result is saved */
    private async getNextTestByStatus(
        runId: string,
        status: StatusOffset,
        project?: string,
    ): Promise<TestItem | undefined> {
        let deleted = false;
        let test: TestItem | undefined = undefined;
        while (!deleted) {
            test = await this.queryNextTest(runId, status, project);
            if (!test) return;
            deleted =
                status === StatusOffset.Pending
                    ? await this.tryToMoveItem(
                          runId,
                          { ...test, meta: { ...test.meta, shardId: this.runContext.shardId } },
                          StatusOffset.Running,
                      )
                    : await this.tryToDeleteItem(runId, test.order);
        }
        if (status === StatusOffset.Pending) {
            await this.connection.docClient.send(
                new UpdateCommand({
                    TableName: this.testsTableName,
                    Key: { [Fields.Id]: runId, [Fields.Order]: 0 },
                    UpdateExpression:
                        'SET #cfg.#rc = if_not_exists(#cfg.#rc, :zero) + :rc, #cfg.#rt = if_not_exists(#cfg.#rt, :zero) + :rt',
                    ExpressionAttributeNames: {
                        '#cfg': Fields.Config,
                        '#rc': 'remainingCount',
                        '#rt': 'remainingTime',
                    },
                    ExpressionAttributeValues: {
                        ':zero': 0,
                        ':rc': -1,
                        ':rt': -test!.ema,
                    },
                }),
            );
        }
        return test;
    }

    private async updateFailedTests(runId: string): Promise<{ count: number; totalEma: number }> {
        let count = 0;
        let totalEma = 0;
        let test = await this.getNextTestByStatus(runId, StatusOffset.Failed);
        while (test) {
            await this.addPendingTestItem(runId, test);
            count++;
            totalEma += test.ema;
            test = await this.getNextTestByStatus(runId, StatusOffset.Failed);
        }
        return { count, totalEma };
    }

    /** Queues again the claimed tests without a result whose shard died */
    private async requeueAbandonedTests(runId: string, testRun: TestRun): Promise<{ count: number; totalEma: number }> {
        const deadShardIds = getDeadShardIds(testRun.shards, this.runContext.shardId);
        const deadShardValues = Object.fromEntries(deadShardIds.map((shardId, index) => [`:shard${index}`, shardId]));
        let count = 0;
        let totalEma = 0;
        let exclusiveStartKey: QueryCommandInput['ExclusiveStartKey'];
        do {
            const queryOutput = await this.connection.docClient.send(
                new QueryCommand({
                    TableName: this.testsTableName,
                    KeyConditionExpression: '#pk = :pk AND #sk BETWEEN :start AND :end',
                    ExpressionAttributeNames: {
                        '#pk': Fields.Id,
                        '#sk': Fields.Order,
                        '#meta': Fields.Meta,
                        '#shardId': 'shardId',
                    },
                    ExpressionAttributeValues: {
                        ':pk': runId,
                        ':start': StatusOffset.Running + 1,
                        ':end': StatusOffset.Running + OFFSET_STEP - 1,
                        ...deadShardValues,
                    },
                    FilterExpression: `#meta.#shardId IN (${Object.keys(deadShardValues).join(', ')})`,
                    ExclusiveStartKey: exclusiveStartKey,
                }),
            );
            for (const item of (queryOutput.Items ?? []) as TestItemDb[]) {
                const test = mapDbToTestItem(item);
                // Skipped when the result was saved meanwhile
                if (await this.tryToMoveItem(runId, test, StatusOffset.Pending)) {
                    count++;
                    totalEma += test.ema;
                }
            }
            exclusiveStartKey = queryOutput.LastEvaluatedKey;
        } while (exclusiveStartKey);
        return { count, totalEma };
    }

    /** Moves a test to another status range, if it is still where it was found */
    private async tryToMoveItem(runId: string, test: TestItem, to: StatusOffset): Promise<boolean> {
        try {
            await this.connection.docClient.send(
                new TransactWriteCommand({
                    TransactItems: [
                        {
                            Delete: {
                                TableName: this.testsTableName,
                                Key: { [Fields.Id]: runId, [Fields.Order]: test.order },
                                ConditionExpression: 'attribute_exists(#pk) AND attribute_exists(#sk)',
                                ExpressionAttributeNames: { '#pk': Fields.Id, '#sk': Fields.Order },
                            },
                        },
                        {
                            Put: {
                                TableName: this.testsTableName,
                                Item: mapTestItemToDb(runId, getTtl(this.ttl), test, to),
                            },
                        },
                    ],
                }),
            );
            return true;
        } catch (error) {
            if (error instanceof TransactionCanceledException) return false;
            throw error;
        }
    }

    private async addPendingTestItem(runId: string, test: TestItem): Promise<void> {
        await this.connection.docClient.send(
            new PutCommand({
                TableName: this.testsTableName,
                Item: mapTestItemToDb(runId, getTtl(this.ttl), test, StatusOffset.Pending),
            }),
        );
    }

    private async queryNextTest(runId: string, start: number, project?: string): Promise<TestItem | undefined> {
        if (project) {
            return this.queryNextTestByProjectWithPagination(runId, start, project);
        }

        const command: QueryCommandInput = {
            TableName: this.testsTableName,
            KeyConditionExpression: '#pk = :pk AND #sk BETWEEN :start AND :end',
            ExpressionAttributeNames: { '#pk': Fields.Id, '#sk': Fields.Order },
            ExpressionAttributeValues: {
                ':pk': runId,
                ':start': 1 + start,
                ':end': start + OFFSET_STEP - 1,
            },
            Limit: 1,
        };
        const queryOutput = await this.connection.docClient.send(new QueryCommand(command));
        if (queryOutput.Count === 0) return;
        return mapDbToTestItem(queryOutput.Items![0] as TestItemDb);
    }

    private async queryNextTestByProjectWithPagination(
        runId: string,
        start: number,
        project: string,
    ): Promise<TestItem | undefined> {
        const command: QueryCommandInput = {
            TableName: this.testsTableName,
            KeyConditionExpression: '#pk = :pk AND #sk BETWEEN :start AND :end',
            ExpressionAttributeNames: {
                '#pk': Fields.Id,
                '#sk': Fields.Order,
                '#meta': Fields.Meta,
                '#projects': 'projects',
            },
            ExpressionAttributeValues: {
                ':pk': runId,
                ':start': 1 + start,
                ':end': start + OFFSET_STEP - 1,
                ':projects': [project],
            },
            FilterExpression: '#meta.#projects = :projects',
            Limit: 1,
        };

        let exclusiveStartKey: QueryCommandInput['ExclusiveStartKey'];
        do {
            const queryOutput = await this.connection.docClient.send(
                new QueryCommand({
                    ...command,
                    ExclusiveStartKey: exclusiveStartKey,
                }),
            );
            if ((queryOutput.Count ?? 0) > 0 && queryOutput.Items?.length) {
                return mapDbToTestItem(queryOutput.Items[0] as TestItemDb);
            }
            exclusiveStartKey = queryOutput.LastEvaluatedKey;
        } while (exclusiveStartKey);

        return;
    }

    private async tryToDeleteItem(runId: string, order: number): Promise<boolean> {
        try {
            await this.connection.docClient.send(
                new DeleteCommand({
                    TableName: this.testsTableName,
                    Key: { [Fields.Id]: runId, [Fields.Order]: order },
                    ConditionExpression: 'attribute_exists(#pk) AND attribute_exists(#sk)',
                    ExpressionAttributeNames: { '#pk': Fields.Id, '#sk': Fields.Order },
                }),
            );
            return true;
        } catch {
            return false;
        }
    }

    async getRemainingCounters(): Promise<{ remainingCount: number; remainingTime: number }> {
        const run = await this.getTestRun(this.runContext.runId);
        const cfg = run[Fields.Config];
        return {
            remainingCount: Math.max(0, cfg?.remainingCount ?? 0),
            remainingTime: Math.max(0, cfg?.remainingTime ?? 0),
        };
    }

    async recordTestResult(test: TestItem, record: RecordResult): Promise<void> {
        const { runId } = this.runContext;
        for (let attempt = 1; ; attempt++) {
            const stored = await this.getTestInfo(test.testId);
            const recorded = record(stored ? toTestHistory(stored) : EMPTY_TEST_HISTORY);
            const history = recorded.history.map((item) => ({
                [Fields.Duration]: item.duration,
                [Fields.Updated]: item.updated,
                [Fields.Status]: item.status,
            }));
            const status = recorded.report.status === TestStatus.Failed ? StatusOffset.Failed : StatusOffset.Succeed;
            try {
                await this.connection.docClient.send(
                    new TransactWriteCommand({
                        TransactItems: [
                            this.writeTestInfo(test.testId, stored, recorded.ema, history),
                            {
                                Delete: {
                                    TableName: this.testsTableName,
                                    Key: {
                                        [Fields.Id]: runId,
                                        [Fields.Order]: (test.order % OFFSET_STEP) + StatusOffset.Running,
                                    },
                                },
                            },
                            {
                                Put: {
                                    TableName: this.testsTableName,
                                    Item: {
                                        ...mapTestItemToDb(runId, getTtl(this.ttl), test, status),
                                        [Fields.Report]: recorded.report,
                                    },
                                },
                            },
                        ],
                    }),
                );
                return;
            } catch (error) {
                const isConflict =
                    error instanceof TransactionCanceledException &&
                    error.CancellationReasons?.some((reason) => reason.Code === 'ConditionalCheckFailed');
                if (!isConflict || attempt >= MAX_RECORD_ATTEMPTS) throw error;
            }
        }
    }

    /** Conditional on the version read, or on the item still missing, so a concurrent write cancels the transaction */
    private writeTestInfo(
        testId: string,
        stored: TestInfoItem | undefined,
        ema: number,
        history: TestInfoItem[Fields.History],
    ): TransactItem {
        if (!stored) {
            return {
                Put: {
                    TableName: this.testsTableName,
                    Item: {
                        [Fields.Id]: testId,
                        [Fields.Order]: 0,
                        [Fields.Created]: Date.now(),
                        [Fields.EMA]: ema,
                        [Fields.History]: history,
                        [Fields.Ttl]: getTtl(this.ttl),
                        [Fields.Version]: 1,
                    },
                    ConditionExpression: 'attribute_not_exists(#pk)',
                    ExpressionAttributeNames: { '#pk': Fields.Id },
                },
            };
        }
        return {
            Update: {
                TableName: this.testsTableName,
                Key: { [Fields.Id]: testId, [Fields.Order]: 0 },
                UpdateExpression: 'SET #h = :h, #ttl = :ttl, #v = #v + :inc, #ema = :ema',
                ConditionExpression: '#v = :v',
                ExpressionAttributeNames: {
                    '#h': Fields.History,
                    '#ttl': Fields.Ttl,
                    '#v': Fields.Version,
                    '#ema': Fields.EMA,
                },
                ExpressionAttributeValues: {
                    ':h': history,
                    ':ttl': getTtl(this.ttl),
                    ':ema': ema,
                    ':v': stored[Fields.Version],
                    ':inc': 1,
                },
            },
        };
    }

    private async getTestInfo(testId: string): Promise<TestInfoItem | undefined> {
        const { Item } = await this.connection.docClient.send(
            new GetCommand({
                TableName: this.testsTableName,
                Key: { [Fields.Id]: testId, [Fields.Order]: 0 },
            }),
        );
        return Item as TestInfoItem | undefined;
    }
}

function toTestHistory(stored: TestInfoItem): TestHistory {
    return {
        ema: stored[Fields.EMA],
        history: stored[Fields.History].map((item) => ({
            duration: item[Fields.Duration],
            updated: item[Fields.Updated],
            status: item[Fields.Status] as TestStatus,
        })),
    };
}
