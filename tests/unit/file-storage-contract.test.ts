import { afterAll, describe } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { defineStorageContract } from '../utils/storage-contract/index.js';

// The file adapter needs no database, so its contract runs with the unit tests for quick feedback
describe('file adapter', () => {
    const directory = mkdtempSync(join(tmpdir(), 'file-storage-contract-'));

    afterAll(async () => {
        await rm(directory, { recursive: true, force: true });
    });

    defineStorageContract(() => ['file', '--directory', directory]);
});
