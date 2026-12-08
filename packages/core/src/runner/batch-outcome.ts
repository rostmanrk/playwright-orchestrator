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

/** Decides the status of each entry in a batch from Playwright's events (docs/architecture/test-status.md) */
export class BatchOutcome {
    private readonly testsById = new Map<string, TestItem>();
    private readonly expectedRunCounts = new Map<string, number>();
    private readonly results = new Map<string, TestInfoResult[]>();
    private readonly childIds = new Map<string, Set<string>>();

    constructor(
        private readonly tests: TestItem[],
        projects: Project[],
    ) {
        const repeatEachByProject = new Map(projects.map((project) => [project.name, project.repeatEach]));
        for (const test of tests) {
            this.testsById.set(test.testId, test);
            this.results.set(test.testId, []);
            this.childIds.set(test.testId, new Set());
            const childCount = test.meta.children?.length ?? 1;
            const expected = test.meta.projects.reduce(
                (count, project) => count + childCount * repeatEachByProject.get(project)!,
                0,
            );
            this.expectedRunCounts.set(test.testId, expected);
        }
    }

    /** `undefined` when the event's test is not in the batch */
    begin(event: TestReportEvent): BatchChild | undefined {
        return this.child(event);
    }

    /** `undefined` when the event's test is not in the batch */
    end(event: TestReportEvent): BatchChildEnd | undefined {
        const child = this.child(event);
        if (!child) return undefined;
        const {
            test: { ok, retries, repeatEachIndex },
            result: { duration, status, retry, error },
            project,
        } = event;
        this.results
            .get(child.test.testId)!
            .push({ duration, status, retry, error, ok, repeatEachIndex, project, childId: child.childId });
        return ok || retries === retry ? { ...child, settled: { ok } } : child;
    }

    /** Final once Playwright has exited (docs/decisions/0003) */
    finish(): BatchEntryOutcome[] {
        return this.tests.map((test) => {
            const results = this.results.get(test.testId)!;
            const reportedRuns = new Set(results.map((result) => result.childId)).size;
            const unreported = reportedRuns < this.expectedRunCounts.get(test.testId)!;
            // No results: keep the estimate so EMA isn't dragged to 0
            const duration = results.length > 0 ? results.reduce((sum, result) => sum + result.duration, 0) : test.ema;
            return {
                test,
                status: unreported ? TestStatus.Failed : computeStatus(results),
                duration,
                unreported,
                childIds: [...this.childIds.get(test.testId)!],
            };
        });
    }

    private child(event: TestReportEvent): BatchChild | undefined {
        const test = this.testsById.get(event.test.testId);
        if (!test) return undefined;
        const { titlePath, repeatEachIndex } = event.test;
        // An array, since titles may contain the ' > ' used to join them for display
        const childId = JSON.stringify([test.testId, event.project, repeatEachIndex, ...titlePath]);
        this.childIds.get(test.testId)!.add(childId);
        return { test, childId };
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
