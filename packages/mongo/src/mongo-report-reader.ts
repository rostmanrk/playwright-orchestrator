import type { ReportReader, TestRunReport } from '@playwright-orchestrator/core';
import { injectable, inject } from 'inversify';
import type { CreateArgs } from './create-args.js';
import { MongoConnection } from './mongo-connection.js';
import { TestDocument, TestRunDocument } from './types.js';
import { MONGO_CONFIG, MONGO_CONNECTION } from './symbols.js';
import { generateTestId, generateRunId } from './helpers.js';

const MAX_ORDER = 0b1111111111111111;

@injectable()
export class MongoReportReader implements ReportReader {
    private readonly runsCollection: string;
    private readonly testsCollection: string;
    private readonly connection: MongoConnection;

    constructor(
        @inject(MONGO_CONFIG) { collectionNamePrefix }: CreateArgs,
        @inject(MONGO_CONNECTION) connection: MongoConnection,
    ) {
        this.connection = connection;
        this.runsCollection = `${collectionNamePrefix}_test_runs`;
        this.testsCollection = `${collectionNamePrefix}_tests`;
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

    private get runs() {
        return this.connection.db.collection<TestRunDocument>(this.runsCollection);
    }

    private get tests() {
        return this.connection.db.collection<TestDocument>(this.testsCollection);
    }
}
