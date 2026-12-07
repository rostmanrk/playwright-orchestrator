import { afterAll, beforeAll, describe, it } from 'vitest';
import { rm } from 'node:fs/promises';
import { Grouping } from '../../packages/core/src/types/adapters.js';
import { testAbandonedClaims } from './test-abandoned-claims.js';
import { defineStorageContract, type ContractCase } from './storage-contract/index.js';
import { testStorage } from './test-storage.js';

export interface Storage {
    /** The adapter name followed by its CLI options, e.g. `['pg', '--connection-string', uri]` */
    storageOptions: string[];
    /** Stops the database, or removes the files the storage wrote */
    stop?: () => Promise<unknown>;
}

export interface StorageSuiteOptions {
    /** Contract cases this adapter fails today; each runs as `it.fails` until its fix removes it from the list */
    knownFailures?: readonly ContractCase[];
}

/** The e2e tests every storage adapter must pass, with the same snapshots, and the storage contract */
export function defineStorageSuite(
    name: string,
    start: () => Promise<Storage>,
    { knownFailures = [] }: StorageSuiteOptions = {},
) {
    const reportsFolder = `./test-reports-folder-${name}`;

    describe(`${name} plugin`, () => {
        let storage: Storage | undefined;

        beforeAll(async () => {
            storage = await start();
        });

        afterAll(async () => {
            await storage?.stop?.();
            await rm(reportsFolder, { recursive: true, force: true });
        });

        it.each([Grouping.Test, Grouping.Project])('grouping by %s', async (grouping) => {
            await testStorage(storage!.storageOptions, reportsFolder, grouping);
        });

        it('re-runs tests claimed by a killed shard', async () => {
            await testAbandonedClaims(storage!.storageOptions);
        });

        defineStorageContract(() => storage!.storageOptions, knownFailures);
    });
}
