import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { FileStore, type LockedRunFile } from '../../packages/file/src/file-store.js';
import { withLock } from '../../packages/file/src/file-utils.js';
import {
    getClaimedRunPath,
    getHistoryRunPath,
    getResultsRunPath,
    getRunConfigPath,
    getRunIdFilePath,
} from '../../packages/file/src/file-paths.js';
import type { TestRun } from '../../packages/core/src/types/adapters.js';
import { RunStatus } from '../../packages/core/src/types/test-info.js';
import { makeConfig, makeTestItem } from '../utils/factories.js';
import { readJson } from '../utils/cli.js';
import { deferred } from '../utils/deferred.js';

vi.mock('../../packages/file/src/file-utils.js', async (importOriginal) => {
    const original = await importOriginal<typeof import('../../packages/file/src/file-utils.js')>();
    return { ...original, withLock: vi.fn(original.withLock) };
});

const RUN_ID = 'run-id';
const testRun: TestRun = { status: RunStatus.Created, updated: 0, shards: {}, config: makeConfig() };
const queue = [makeTestItem('a.spec.ts > test')];

let dir: string;

beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'file-store-'));
    vi.mocked(withLock).mockClear();
});

afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
});

/** The files whose locks were asked for, in order */
function lockedFiles() {
    return vi.mocked(withLock).mock.calls.map(([file]) => file);
}

describe('FileStore', () => {
    it('writes the files of a new run', async () => {
        await new FileStore({ directory: dir }).createRun(RUN_ID, testRun, queue);

        expect(await readJson(getRunConfigPath(dir, RUN_ID))).toEqual(testRun);
        expect(await readJson(getRunIdFilePath(dir, RUN_ID))).toEqual(queue);
        expect(await readJson(getResultsRunPath(dir, RUN_ID))).toEqual([]);
        expect(await readJson(getClaimedRunPath(dir, RUN_ID))).toEqual({});
        expect(lockedFiles()).toEqual([]);
    });

    it('takes the queue lock before the config lock, whatever order they are asked in', async () => {
        const store = new FileStore({ directory: dir });
        await store.createRun(RUN_ID, testRun, queue);
        const queueLockTaken = deferred();
        const queueHeld = deferred();
        const otherShard = withLock(getRunIdFilePath(dir, RUN_ID), () => {
            queueLockTaken.resolve();
            return queueHeld.promise;
        });
        await queueLockTaken.promise;
        vi.mocked(withLock).mockClear();

        const reading = store.withRunFiles(RUN_ID, ['config', 'queue'], (files) => files.read('config'));
        await vi.waitFor(() => expect(lockedFiles()).toEqual([getRunIdFilePath(dir, RUN_ID)]));
        // Another shard can take the config lock while this one waits for the queue lock
        await withLock(getRunConfigPath(dir, RUN_ID), () => Promise.resolve());
        queueHeld.resolve();
        await otherShard;

        await expect(reading).resolves.toEqual(testRun);
        expect(lockedFiles()).toEqual([
            getRunIdFilePath(dir, RUN_ID),
            getRunConfigPath(dir, RUN_ID),
            getRunConfigPath(dir, RUN_ID),
        ]);
    });

    it('reads a missing claimed file as no claims', async () => {
        const store = new FileStore({ directory: dir });
        await store.createRun(RUN_ID, testRun, queue);
        await rm(getClaimedRunPath(dir, RUN_ID));

        const claimed = await store.withRunFiles(RUN_ID, ['queue'], (files) => files.read('claimed'));

        expect(claimed).toEqual({});
    });

    it('reaches the claimed file only with the queue lock', async () => {
        const store = new FileStore({ directory: dir });
        await store.createRun(RUN_ID, testRun, queue);
        const widenedNames: LockedRunFile[] = ['config', 'results'];

        await expect(
            // @ts-expect-error 'claimed' needs 'queue' in the locked files
            store.withRunFiles(RUN_ID, ['config', 'results'], (files) => files.read('claimed')),
        ).rejects.toThrow('The claimed file needs the queue lock');
        await expect(
            store.withRunFiles(RUN_ID, widenedNames, (files) =>
                files.write('claimed', { [queue[0].testId]: queue[0] }),
            ),
        ).rejects.toThrow('The claimed file needs the queue lock');
        expect(await readJson(getClaimedRunPath(dir, RUN_ID))).toEqual({});
    });

    it('writes a file before the action goes on', async () => {
        const store = new FileStore({ directory: dir });
        await store.createRun(RUN_ID, testRun, queue);
        const claimed = { [queue[0].testId]: queue[0] };
        let onDisk: unknown;

        await store.withRunFiles(RUN_ID, ['queue'], async (files) => {
            await files.write('claimed', claimed);
            onDisk = JSON.parse(await readFile(getClaimedRunPath(dir, RUN_ID), 'utf-8'));
        });

        expect(onDisk).toEqual(claimed);
    });

    it('creates the directory and the history file when missing, and takes only the history lock', async () => {
        const directory = join(dir, 'new');
        const store = new FileStore({ directory });

        const histories = await store.withHistory((history) => history.read());

        expect(histories).toEqual({});
        expect(existsSync(getHistoryRunPath(directory))).toBe(true);
        expect(lockedFiles()).toEqual([getHistoryRunPath(directory)]);
    });
});
