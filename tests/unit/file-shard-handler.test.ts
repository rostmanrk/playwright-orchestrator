import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { lock } from 'proper-lockfile';
import { FileShardHandler } from '../../packages/file/src/file-shard-handler.js';
import { withLock } from '../../packages/file/src/file-utils.js';
import {
    getClaimedRunPath,
    getResultsRunPath,
    getRunConfigPath,
    getRunIdFilePath,
} from '../../packages/file/src/file-paths.js';
import type { ClaimedTests, ResultTestItem } from '../../packages/file/src/types.js';
import { Grouping } from '../../packages/core/src/types/adapters.js';
import type { TestItem, TestRun } from '../../packages/core/src/types/adapters.js';
import { RunStatus, TestStatus } from '../../packages/core/src/types/test-info.js';
import { makeConfig, makeProject, makeTestItem } from '../utils/factories.js';
import { readJson } from '../utils/cli.js';
import { deferred } from '../utils/deferred.js';

// Spies that call through, so tests can see which locks are requested and with which retry options
vi.mock('proper-lockfile', async (importOriginal) => {
    const original = await importOriginal<typeof import('proper-lockfile')>();
    return { ...original, lock: vi.fn(original.lock) };
});
vi.mock('../../packages/file/src/file-utils.js', async (importOriginal) => {
    const original = await importOriginal<typeof import('../../packages/file/src/file-utils.js')>();
    return { ...original, withLock: vi.fn(original.withLock) };
});

const RUN_ID = 'run-id';
const HEARTBEAT = { heartbeatInterval: 15_000, heartbeatTimeout: 60_000 };

let dir: string;

function makeTest(order: number, ema = order * 1000): TestItem {
    return makeTestItem(`a.spec.ts > test ${order}`, {
        order,
        ema,
        meta: { file: 'a.spec.ts', position: `${order}:1`, titlePath: [] },
    });
}

function claimedBy(test: TestItem, shardId: string): TestItem {
    return { ...test, meta: { ...test.meta, shardId } };
}

function makeResult(test: TestItem, status: TestStatus): ResultTestItem {
    return { ...test, status, report: { duration: 1, ema: test.ema, fails: 0, title: test.testId } };
}

async function writeJson(file: string, data: unknown) {
    await writeFile(file, JSON.stringify(data));
}

/** A finished run of tests grouped by test */
function makeRun(overrides: Partial<TestRun> = {}): TestRun {
    return {
        status: RunStatus.Finished,
        updated: 0,
        shards: {},
        config: makeConfig({ options: { grouping: Grouping.Test } }),
        ...overrides,
    };
}

function makeHandler(shardId: string) {
    return new FileShardHandler({ directory: dir }, { runId: RUN_ID, shardId, outputFolder: '', ...HEARTBEAT });
}

beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'file-shard-handler-'));
});

afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
});

describe('FileShardHandler repeat run', () => {
    it('queues failed tests together with tests the previous run never claimed', async () => {
        await writeJson(getRunConfigPath(dir, RUN_ID), makeRun());
        // The previous run was interrupted before it claimed tests 4 and 5
        await writeJson(getRunIdFilePath(dir, RUN_ID), [makeTest(5), makeTest(4)]);
        await writeJson(getResultsRunPath(dir, RUN_ID), [
            makeResult(makeTest(3), TestStatus.Failed),
            makeResult(makeTest(2), TestStatus.Passed),
            makeResult(makeTest(1), TestStatus.Failed),
        ]);
        await writeJson(getClaimedRunPath(dir, RUN_ID), {});

        const config = await makeHandler('shard').startShard();

        const queue = await readJson<TestItem[]>(getRunIdFilePath(dir, RUN_ID));
        // Tests are popped from the end, so the lowest order runs first
        expect(queue.map((test) => test.order)).toEqual([5, 4, 3, 1]);
        expect(queue.every((test) => !('status' in test))).toBe(true);
        const results = await readJson<ResultTestItem[]>(getResultsRunPath(dir, RUN_ID));
        expect(results.map((test) => test.order)).toEqual([2]);
        expect(config.remainingCount).toBe(4);
        expect(config.remainingTime).toBe(13_000);
        expect((await readJson<TestRun>(getRunConfigPath(dir, RUN_ID))).status).toBe(RunStatus.RepeatRun);
    });
});

describe('FileShardHandler claimed tests', () => {
    const chromeConfig = makeConfig({ projects: [makeProject('chrome')], options: { grouping: Grouping.Test } });

    async function startRepeatRun(shards: TestRun['shards'], claimed: ClaimedTests) {
        await writeJson(getRunConfigPath(dir, RUN_ID), makeRun({ shards, config: chromeConfig }));
        await writeJson(getRunIdFilePath(dir, RUN_ID), []);
        await writeJson(getResultsRunPath(dir, RUN_ID), []);
        await writeJson(getClaimedRunPath(dir, RUN_ID), claimed);
        return {
            config: await makeHandler('new').startShard(),
            queue: (await readJson<TestItem[]>(getRunIdFilePath(dir, RUN_ID))).map((test) => test.order),
            claimed: Object.keys(await readJson<ClaimedTests>(getClaimedRunPath(dir, RUN_ID))),
        };
    }

    it('records the claiming shard and moves its aliveUntil on each heartbeat', async () => {
        const now = vi.spyOn(Date, 'now').mockReturnValue(1000);
        await writeJson(getRunConfigPath(dir, RUN_ID), makeRun({ status: RunStatus.Created, config: chromeConfig }));
        // The shard of an earlier claim is replaced
        await writeJson(getRunIdFilePath(dir, RUN_ID), [makeTest(2), claimedBy(makeTest(1), 'earlier')]);
        await writeJson(getClaimedRunPath(dir, RUN_ID), {});
        const handler = makeHandler('shard');
        const readShard = async () => (await readJson<TestRun>(getRunConfigPath(dir, RUN_ID))).shards.shard;

        await handler.startShard();
        expect(await readShard()).toEqual({
            shardId: 'shard',
            started: 1000,
            aliveUntil: 1000 + HEARTBEAT.heartbeatTimeout,
        });

        const test = await handler.getNextTest(chromeConfig);
        expect(test?.order).toBe(1);
        expect(await readJson<ClaimedTests>(getClaimedRunPath(dir, RUN_ID))).toEqual({
            [makeTest(1).testId]: claimedBy(makeTest(1), 'shard'),
        });

        now.mockReturnValue(5000);
        await handler.heartbeat();
        expect((await readShard()).aliveUntil).toBe(5000 + HEARTBEAT.heartbeatTimeout);
    });

    it('queues claims of dead shards and of an earlier process with the same id', async () => {
        const now = Date.now();
        const { queue, claimed, config } = await startRepeatRun(
            {
                // Killed: its heartbeat stopped
                killed: { shardId: 'killed', started: 0, aliveUntil: now - 1000 },
                // Finished the first run, but its id is running the repeat run
                reused: { shardId: 'reused', started: 0, finished: 1, aliveUntil: now + 60_000 },
            },
            {
                [makeTest(1).testId]: claimedBy(makeTest(1), 'killed'),
                [makeTest(2).testId]: claimedBy(makeTest(2), 'reused'),
                // Claimed by an earlier process with the starting shard's id
                [makeTest(3).testId]: claimedBy(makeTest(3), 'new'),
            },
        );

        expect(queue).toEqual([3, 1]);
        expect(claimed).toEqual([makeTest(2).testId]);
        expect(config.remainingCount).toBe(2);
    });
});

describe('FileShardHandler.startShard', () => {
    async function writeFinishedRun() {
        await writeJson(getRunConfigPath(dir, RUN_ID), makeRun());
        await writeJson(getRunIdFilePath(dir, RUN_ID), []);
        await writeJson(getResultsRunPath(dir, RUN_ID), [makeResult(makeTest(1), TestStatus.Failed)]);
    }

    it('starts a repeat run of a run that has no claimed file', async () => {
        await writeFinishedRun();
        await makeHandler('new').startShard();
        expect((await readJson<TestItem[]>(getRunIdFilePath(dir, RUN_ID))).map((test) => test.order)).toEqual([1]);
    });

    it.each([
        ['queue', 'claim tests', () => getRunIdFilePath(dir, RUN_ID)],
        ['results', 'save results', () => getResultsRunPath(dir, RUN_ID)],
    ])('waits for the %s lock, which shards still running hold while they %s', async (_lock, _action, lockFile) => {
        await writeFinishedRun();
        await writeJson(getClaimedRunPath(dir, RUN_ID), {});
        const events: string[] = [];
        const lockTaken = deferred();
        const held = deferred();
        const locked = withLock(lockFile(), () => {
            lockTaken.resolve();
            return held.promise;
        });
        await lockTaken.promise;
        vi.mocked(withLock).mockClear();

        const starting = makeHandler('new')
            .startShard()
            .then(() => events.push('started'));
        // Release the lock only once the shard has asked for it
        await vi.waitFor(() => expect(withLock).toHaveBeenCalledWith(lockFile(), expect.any(Function)));
        events.push('released');
        held.resolve();
        await Promise.all([locked, starting]);

        expect(events).toEqual(['released', 'started']);
    });

    it('does not queue a claim whose test already has a result, e.g. after a crash before the claim was removed', async () => {
        await writeFinishedRun();
        await writeJson(getResultsRunPath(dir, RUN_ID), [
            makeResult(makeTest(1), TestStatus.Failed),
            makeResult(makeTest(2), TestStatus.Passed),
        ]);
        await writeJson(getClaimedRunPath(dir, RUN_ID), {
            [makeTest(1).testId]: claimedBy(makeTest(1), 'new'),
            [makeTest(2).testId]: claimedBy(makeTest(2), 'new'),
            [makeTest(3).testId]: claimedBy(makeTest(3), 'new'),
        });
        await makeHandler('new').startShard();
        // Test 1 is queued once, as failed; test 2 passed; test 3 has no result
        expect((await readJson<TestItem[]>(getRunIdFilePath(dir, RUN_ID))).map((test) => test.order)).toEqual([3, 1]);
        expect(await readJson<ClaimedTests>(getClaimedRunPath(dir, RUN_ID))).toEqual({});
    });
});

describe('withLock', () => {
    it('retries a contended lock every 50-100ms, for longer than a lock takes to go stale', async () => {
        const file = join(dir, 'locked.json');
        await writeFile(file, '');
        vi.mocked(lock).mockClear();

        const results = await Promise.all(
            Array.from({ length: 20 }, (_, index) => withLock(file, () => Promise.resolve(index))),
        );

        expect(results).toEqual(Array.from({ length: 20 }, (_, index) => index));
        // The default backoff starts at 1s and doubles, so 20 contenders took many seconds
        const { retries } = vi.mocked(lock).mock.calls[0][1] as {
            retries: { retries: number; minTimeout: number; maxTimeout: number };
        };
        expect(retries.maxTimeout).toBeLessThanOrEqual(100);
        // Every retry waits at least minTimeout, and proper-lockfile treats a lock as stale after 10s, so a lock left by a
        // crashed process is taken over before the retries run out
        expect(retries.retries * retries.minTimeout).toBeGreaterThanOrEqual(10_000);
    });
});
