import { RunStatus, TestItem, TestReport, TestRunConfig, TestShard, TestStatus } from '@playwright-orchestrator/core';
import { Binary, Document } from 'mongodb';

export interface TestRunDocument extends Document {
    _id: Binary;
    status: RunStatus;
    shards: Record<string, TestShard>;
    config: TestRunConfig;
    updated: Date;
}

export interface TestDocument extends Document, Omit<TestItem, 'order'> {
    _id: Binary;
    runId?: string;
    order?: number;
    status: TestStatus;
    updated: Date;
    report?: TestReport;
}

export interface TestInfoDocument extends Document {
    _id: string;
    create: Date;
    ema: number;
    /** Incremented by every result; missing on documents written before it was added */
    version?: number;
    history: {
        duration: number;
        status: TestStatus;
        updated: Date;
    }[];
}
