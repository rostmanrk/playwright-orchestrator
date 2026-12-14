import type { TestItem, TestRun, TestSortItem } from '../types/adapters.js';

/** Storage for the `create` command */
export interface TestRunStore {
    /** Loads the test history of each test by test ID, first storing an empty history for each test that has none */
    loadTestHistories(tests: TestItem[]): Promise<Map<string, TestSortItem>>;
    /** Saves the run and its queue; `tests` are in claim order, `order` 1 first */
    saveRun(runId: string, testRun: TestRun, tests: TestItem[]): Promise<void>;
}
