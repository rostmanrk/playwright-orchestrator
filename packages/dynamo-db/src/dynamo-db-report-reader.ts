import type { ReportReader, TestRunReport } from '@playwright-orchestrator/core';
import { injectable, inject } from 'inversify';
import type { CreateArgs } from './create-args.js';
import { QueryCommand, GetCommand } from '@aws-sdk/lib-dynamodb';
import { Fields } from './constants.js';
import { TestItemDb, TestRunDb } from './types.js';
import { DynamoDbConnection } from './dynamo-db-connection.js';
import { DYNAMO_CONFIG, DYNAMO_CONNECTION } from './symbols.js';

@injectable()
export class DynamoDbReportReader implements ReportReader {
    private readonly testsTableName: string;
    private readonly connection: DynamoDbConnection;

    constructor(
        @inject(DYNAMO_CONFIG) createArgs: CreateArgs,
        @inject(DYNAMO_CONNECTION) connection: DynamoDbConnection,
    ) {
        this.connection = connection;
        this.testsTableName = `${createArgs.tableNamePrefix}-tests`;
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
