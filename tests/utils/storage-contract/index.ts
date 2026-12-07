import 'reflect-metadata';
import { afterEach, beforeAll, describe } from 'vitest';
import { createHarness } from './harness.js';
import { defineClaimingContract, type ClaimingCase } from './claiming.js';
import { defineRepeatRunContract, type RepeatRunCase } from './repeat-run.js';
import { defineResultsContract, type ResultsCase } from './results.js';

/** Stable IDs of the contract cases, used to mark an adapter's known failures */
export type ContractCase = ClaimingCase | RepeatRunCase | ResultsCase;

/**
 * Cases every storage adapter must pass, run directly against the storage seam: `Initializer`, `TestRunCreator`,
 * `ShardHandler` and `Adapter`. Each case uses a new run and test IDs of its own, so cases share one database.
 * See docs/decisions/0017-contract-suite-at-the-storage-seam.md.
 */
export function defineStorageContract(getStorageOptions: () => string[], knownFailures: readonly ContractCase[] = []) {
    const harness = createHarness(getStorageOptions, knownFailures);

    describe('storage contract', () => {
        beforeAll(() => harness.initialize());
        afterEach(() => harness.closeContainers());

        defineClaimingContract(harness);
        defineRepeatRunContract(harness);
        defineResultsContract(harness);
    });
}
