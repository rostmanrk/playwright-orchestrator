import type { HistoryItem, TestItem, TestReport } from '@playwright-orchestrator/core';

export interface ResultTestItem extends TestItem {
    report: TestReport;
}

/** Claimed tests without a result, by test id. The claiming shard is in `meta.shardId`. */
export type ClaimedTests = Record<string, TestItem>;

export interface TestHistoryItem {
    ema: number;
    created: number;
    history: HistoryItem[];
}
