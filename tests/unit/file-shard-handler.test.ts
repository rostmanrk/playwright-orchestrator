import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { lock } from 'proper-lockfile';
import { FileShardHandler } from '../../packages/file/src/file-shard-handler.js';
import { FileStore } from '../../packages/file/src/file-store.js';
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
import { makeConfig, makeTestItem } from '../utils/factories.js';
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
    const { file, position, projects } = test.meta;
    return {
        ...test,
        report: {
            file,
            position,
            projects,
            status,
            duration: 1,
            averageDuration: test.ema,
            fails: 0,
            title: test.testId,
        },
    };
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
    return new FileShardHandler(new FileStore({ directory: dir }), {
        runId: RUN_ID,
        shardId,
        outputFolder: '',
        ...HEARTBEAT,
    });
}

beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'file-shard-handler-'));
});

afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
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

describe('FileShardHandler.recordTestResult', () => {
    it("saves the result and removes the test's claim", async () => {
        await writeJson(getRunIdFilePath(dir, RUN_ID), []);
        await writeJson(getResultsRunPath(dir, RUN_ID), []);
        await writeJson(getClaimedRunPath(dir, RUN_ID), {
            [makeTest(1).testId]: claimedBy(makeTest(1), 'shard'),
            [makeTest(2).testId]: claimedBy(makeTest(2), 'other'),
        });
        const saved = makeResult(makeTest(1), TestStatus.Passed);

        await makeHandler('shard').recordTestResult(makeTest(1), ({ ema, history }) => ({
            ema,
            history,
            report: saved.report,
        }));

        expect(await readJson<ResultTestItem[]>(getResultsRunPath(dir, RUN_ID))).toEqual([saved]);
        expect(await readJson<ClaimedTests>(getClaimedRunPath(dir, RUN_ID))).toEqual({
            [makeTest(2).testId]: claimedBy(makeTest(2), 'other'),
        });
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
