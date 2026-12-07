import { EMPTY_TEST_HISTORY, TestStatus } from '@playwright-orchestrator/core';
import type { Adapter, RecordResult, TestHistory, TestItem, TestRunReport } from '@playwright-orchestrator/core';
import { injectable, inject } from 'inversify';
import type { CreateArgs } from './create-args.js';
import { TransactionCanceledException } from '@aws-sdk/client-dynamodb';
import { QueryCommand, GetCommand, TransactWriteCommand } from '@aws-sdk/lib-dynamodb';
import type { TransactWriteCommandInput } from '@aws-sdk/lib-dynamodb';
import { mapTestItemToDb, getTtl } from './helpers.js';
import { Fields, OFFSET_STEP, StatusOffset } from './constants.js';
import { TestInfoItem, TestItemDb, TestRunDb } from './types.js';
import { DynamoDbConnection } from './dynamo-db-connection.js';
import { DYNAMO_CONFIG, DYNAMO_CONNECTION } from './symbols.js';

const MAX_RECORD_ATTEMPTS = 6;

type TransactItem = NonNullable<TransactWriteCommandInput['TransactItems']>[number];

@injectable()
export class DynamoDbAdapter implements Adapter {
    private readonly testsTableName: string;
    /** Item TTL in days */
    private readonly ttl: number;
    private readonly connection: DynamoDbConnection;

    constructor(
        @inject(DYNAMO_CONFIG) createArgs: CreateArgs,
        @inject(DYNAMO_CONNECTION) connection: DynamoDbConnection,
    ) {
        this.connection = connection;
        this.testsTableName = `${createArgs.tableNamePrefix}-tests`;
        this.ttl = createArgs.ttl * 24 * 60 * 60;
    }

    async getReportData(runId: string): Promise<TestRunReport> {
        const { [Fields.Config]: config, [Fields.Shards]: shards } = await this.getTestRun(runId);
        const tests = await this.queryAllTests(runId);
        return {
            runId,
            config,
            shards,
            tests: tests.filter((test) => test[Fields.Report]).map((test) => test[Fields.Report]!),
        };
    }

    async recordTestResult(runId: string, test: TestItem, record: RecordResult): Promise<void> {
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

    private async getTestRun(runId: string): Promise<TestRunDb> {
        const configRequest = await this.connection.docClient.send(
            new GetCommand({
                TableName: this.testsTableName,
                Key: { [Fields.Id]: runId, [Fields.Order]: 0 },
            }),
        );
        if (!configRequest.Item) {
            throw new Error(`Run ${runId} not found.`);
        }
        return configRequest.Item as TestRunDb;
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

    private async queryAllTests(runId: string): Promise<TestItemDb[]> {
        const { Items } = await this.connection.docClient.send(
            new QueryCommand({
                TableName: this.testsTableName,
                KeyConditionExpression: '#pk = :pk AND #sk > :start',
                ExpressionAttributeNames: { '#pk': Fields.Id, '#sk': Fields.Order },
                ExpressionAttributeValues: { ':pk': runId, ':start': 0 },
            }),
        );
        return Items as TestItemDb[];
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
