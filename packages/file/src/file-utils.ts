import { randomUUID } from 'node:crypto';
import { open, readFile, rename, rm } from 'node:fs/promises';
import { dirname } from 'node:path';
import { lock } from 'proper-lockfile';

/** Fast retries for short-held locks; total retry time outlasts the 10s stale timeout (docs/decisions/0009) */
const LOCK_RETRIES = { retries: 200, minTimeout: 50, maxTimeout: 100, randomize: true };

/**
 * Runs the action while holding a cross-process lock on the file.
 * The file must exist, since the lock path is resolved through realpath.
 */
export async function withLock<T>(file: string, action: () => Promise<T>): Promise<T> {
    const release = await lock(file, { retries: LOCK_RETRIES });
    try {
        return await action();
    } finally {
        await release();
    }
}

/**
 * Writes to a temp file in the same directory, flushes it to disk, then renames it over the target,
 * so readers never observe a partially written file and a crash never leaves the target truncated.
 */
export async function writeFileAtomic(file: string, data: string): Promise<void> {
    const tempFile = `${file}.${process.pid}.${randomUUID()}.tmp`;
    try {
        const handle = await open(tempFile, 'w');
        try {
            await handle.writeFile(data, 'utf-8');
            await handle.sync();
        } finally {
            await handle.close();
        }
        await rename(tempFile, file);
    } catch (error) {
        await rm(tempFile, { force: true });
        throw error;
    }
    await syncDirectory(dirname(file));
}

/** Persists the rename itself. Directories can't be opened for fsync on Windows. */
async function syncDirectory(directory: string): Promise<void> {
    if (process.platform === 'win32') return;
    const handle = await open(directory, 'r');
    try {
        await handle.sync();
    } finally {
        await handle.close();
    }
}

/** Creates the file with `data` unless it exists; safe when several processes race to create it */
export async function createFileIfMissing(file: string, data: string): Promise<void> {
    try {
        const handle = await open(file, 'wx');
        try {
            await handle.writeFile(data, 'utf-8');
            await handle.sync();
        } finally {
            await handle.close();
        }
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
}

/** Parses a JSON file. A missing file gives `whenMissing()` when it is given, and fails otherwise. */
export async function readJson<T>(file: string, whenMissing?: () => T): Promise<T> {
    try {
        return JSON.parse(await readFile(file, 'utf-8')) as T;
    } catch (error) {
        if (whenMissing && (error as NodeJS.ErrnoException).code === 'ENOENT') return whenMissing();
        throw error;
    }
}

export function writeJson(file: string, contents: unknown): Promise<void> {
    return writeFileAtomic(file, JSON.stringify(contents, null, 2));
}
