import { afterEach, describe, it, expect, vi } from 'vitest';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { removeTrackedTempFiles, trackTempFile } from '../../packages/core/src/helpers/temp-files.js';

vi.mock('node:fs/promises', async (importOriginal) => {
    const fsPromises = await importOriginal<typeof import('node:fs/promises')>();
    return { ...fsPromises, rm: vi.fn(fsPromises.rm) };
});

const folders: string[] = [];

afterEach(() => {
    removeTrackedTempFiles();
    for (const folder of folders.splice(0)) {
        rmSync(folder, { recursive: true, force: true });
    }
});

/** A file that exists, in a new temporary folder */
function makeFile() {
    const folder = mkdtempSync(path.join(tmpdir(), 'temp-files-'));
    folders.push(folder);
    const file = path.join(folder, 'file.txt');
    writeFileSync(file, '');
    return file;
}

describe('trackTempFile', () => {
    it('removes a file on exit when nothing removed it before', () => {
        const file = makeFile();
        trackTempFile(file);

        removeTrackedTempFiles();

        expect(existsSync(file)).toBe(false);
    });

    it('stops tracking a file once remove has removed it', async () => {
        const file = makeFile();
        await trackTempFile(file).remove();
        writeFileSync(file, 'written again by someone else');

        removeTrackedTempFiles();

        expect(existsSync(file)).toBe(true);
    });

    it('still removes a file on exit when remove fails', async () => {
        const file = makeFile();
        const error = new Error('EBUSY');
        vi.mocked(rm).mockRejectedValueOnce(error);

        await expect(trackTempFile(file).remove()).rejects.toBe(error);
        removeTrackedTempFiles();

        expect(existsSync(file)).toBe(false);
    });
});
