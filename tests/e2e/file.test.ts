import { rm } from 'node:fs/promises';
import { defineStorageSuite } from '../utils/storage-suite.js';

const filesFolder = 'test-runs-folder';

defineStorageSuite('file', () =>
    Promise.resolve({
        storageOptions: ['file', '--directory', filesFolder],
        stop: () => rm(filesFolder, { recursive: true, force: true }),
    }),
);
