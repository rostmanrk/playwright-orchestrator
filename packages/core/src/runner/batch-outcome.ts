import type { TestItem } from '../types/adapters.js';
import type { TestInfoResult, TestReportEvent } from '../types/reporter.js';
import { type Project, TestStatus } from '../types/test-info.js';

export interface BatchChild {
    test: TestItem;
    /** One Playwright test of the entry, in one project and repeat; the same for each of its retries */
    childId: string;
}

export interface BatchChildEnd extends BatchChild {
    /** Set on the child's last attempt: one that passed, or the last retry */
    settled?: { ok: boolean };
}

export interface BatchEntryOutcome {
    test: TestItem;
    status: TestStatus;
    /** Every attempt summed, or the scheduled `ema` when nothing reported */
    duration: number;
    /** Fewer runs reported than expected (docs/decisions/0004) */
    unreported: boolean;
    childIds: string[];
}

export function entryPassed({ status }: BatchEntryOutcome): boolean {
    return status === TestStatus.Passed;
}

export interface BatchResult {
    /** The entries whose results were saved */
    outcomes: BatchEntryOutcome[];
    /** Why the batch failed to start, run or save; the shard stops claiming batches */
    error?: Error;
}

interface BatchEntry {
    test: TestItem;
    expectedRunCount: number;
    results: TestInfoResult[];
    childIds: Set<string>;
}

/** Decides the status of each entry in a batch from Playwright's events (docs/architecture/test-status.md) */
export class BatchOutcome {
    private readonly entries = new Map<string, BatchEntry>();

    /** Throws when a test names a project that `projects` lacks */
    constructor(tests: TestItem[], projects: Project[]) {
        const repeatEachByProject = new Map(projects.map((project) => [project.name, project.repeatEach]));
        for (const test of tests) {
            const childCount = test.meta.children?.length ?? 1;
            const expectedRunCount = test.meta.projects.reduce((count, project) => {
                const repeatEach = repeatEachByProject.get(project);
                if (repeatEach === undefined) {
                    throw new Error(`Test ${test.testId} names project ${project}, which the run config does not have`);
                }
                return count + childCount * repeatEach;
            }, 0);
            this.entries.set(test.testId, { test, expectedRunCount, results: [], childIds: new Set() });
        }
    }

    /** `undefined` when the event's test is not in the batch */
    begin(event: TestReportEvent): BatchChild | undefined {
        return this.child(event)?.child;
    }

    /** `undefined` when the event's test is not in the batch */
    end(event: TestReportEvent): BatchChildEnd | undefined {
        const found = this.child(event);
        if (!found) return undefined;
        const { entry, child } = found;
        const {
            test: { ok, retries, repeatEachIndex },
            result: { duration, status, retry, error },
            project,
        } = event;
        entry.results.push({ duration, status, retry, error, ok, repeatEachIndex, project, childId: child.childId });
        return ok || retries === retry ? { ...child, settled: { ok } } : child;
    }

    /** Final once Playwright has exited (docs/decisions/0003) */
    finish(): BatchEntryOutcome[] {
        return [...this.entries.values()].map(({ test, expectedRunCount, results, childIds }) => {
            const reportedRuns = new Set(results.map((result) => result.childId)).size;
            const unreported = reportedRuns < expectedRunCount;
            const duration = results.length > 0 ? results.reduce((sum, result) => sum + result.duration, 0) : test.ema;
            return {
                test,
                status: unreported ? TestStatus.Failed : computeStatus(results),
                duration,
                unreported,
                childIds: [...childIds],
            };
        });
    }

    /** Registers the event's child with its entry */
    private child(event: TestReportEvent): { entry: BatchEntry; child: BatchChild } | undefined {
        const entry = this.entries.get(event.test.testId);
        if (!entry) return undefined;
        const { titlePath, repeatEachIndex } = event.test;
        // An array, since titles may contain the ' > ' used to join them for display
        const childId = JSON.stringify([entry.test.testId, event.project, repeatEachIndex, ...titlePath]);
        entry.childIds.add(childId);
        return { entry, child: { test: entry.test, childId } };
    }
}

/** Serial groups report children skipped after a failure as ok, so every child's last result counts */
function computeStatus(results: TestInfoResult[]): TestStatus {
    const lastByRun = new Map<string, Map<number, Map<string, TestInfoResult>>>();
    for (const result of results) {
        if (!lastByRun.has(result.project)) lastByRun.set(result.project, new Map());
        const byRepeat = lastByRun.get(result.project)!;
        if (!byRepeat.has(result.repeatEachIndex)) byRepeat.set(result.repeatEachIndex, new Map());
        byRepeat.get(result.repeatEachIndex)!.set(result.childId, result);
    }
    const passed = [...lastByRun.values()].every((byRepeat) =>
        [...byRepeat.values()].some((lastByChild) => [...lastByChild.values()].every((result) => result.ok)),
    );
    return passed ? TestStatus.Passed : TestStatus.Failed;
}
