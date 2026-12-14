import 'reflect-metadata';
import { afterEach, beforeAll, describe } from 'vitest';
import { createHarness } from './harness.js';
import { defineClaimingContract } from './claiming.js';
import { defineRepeatRunContract } from './repeat-run.js';
import { defineResultsContract } from './results.js';

/**
 * Cases every storage adapter must pass, run directly against the storage seam: `Initializer`, `TestRunStore`,
 * `ShardHandler` and `ReportReader`. Each case uses a new run and test IDs of its own, so cases share one database.
 */
export function defineStorageContract(getStorageOptions: () => string[]) {
    const harness = createHarness(getStorageOptions);

    describe('storage contract', () => {
        beforeAll(() => harness.initialize());
        afterEach(() => harness.closeContainers());

        defineClaimingContract(harness);
        defineRepeatRunContract(harness);
        defineResultsContract(harness);
    });
}
