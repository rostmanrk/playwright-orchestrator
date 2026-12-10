const TEST_RUN = 'TR';
const TESTS = 'T';
const TEST_HISTORY = 'TI';

export interface RunKeys {
    config: string;
    status: string;
    updated: string;
    shards: string;
    /** The shards' aliveUntil, by shard id */
    heartbeats: string;
    remainingCount: string;
    remainingTime: string;
    /** Results by test id */
    reports: string;
    /** The list of results that runs saved by older versions kept */
    legacyReports: string;
    /** The main queue, or a project's queue when the tests are grouped by project */
    queue(project?: string): string;
    failed: string;
    /** Claimed tests without a result, by test id */
    claimed: string;
    /** The shard that claimed each test in `claimed`, by test id */
    claimedShards: string;
}

/** Shared by every run, so their names cannot change */
export interface TestHistoryKeys {
    ema: string;
    history: string;
    fails: string;
    created: string;
}

export interface RedisKeys {
    run(runId: string): RunKeys;
    testHistory(testId: string): TestHistoryKeys;
}

/** Every key the redis adapter stores, under `namePrefix` */
export function redisKeys(namePrefix: string): RedisKeys {
    return {
        run(runId) {
            const runData = `${namePrefix}:${TEST_RUN}:${runId}`;
            const tests = `${namePrefix}:${TESTS}:${runId}`;
            return {
                config: `${runData}:config`,
                status: `${runData}:status`,
                updated: `${runData}:updated`,
                shards: `${runData}:shards`,
                heartbeats: `${runData}:heartbeats`,
                remainingCount: `${runData}:remainingCount`,
                remainingTime: `${runData}:remainingTime`,
                reports: `${runData}:reports`,
                legacyReports: `${runData}:report`,
                queue: (project) => (project === undefined ? `${tests}:queue` : `${tests}:queue:${project}`),
                failed: `${tests}:failed`,
                claimed: `${tests}:claimed`,
                claimedShards: `${tests}:claimed:shard`,
            };
        },
        testHistory(testId) {
            const testHistory = `${namePrefix}:${TEST_HISTORY}:${testId}`;
            return {
                ema: `${testHistory}:ema`,
                history: `${testHistory}:history`,
                fails: `${testHistory}:fails`,
                created: `${testHistory}:created`,
            };
        },
    };
}
