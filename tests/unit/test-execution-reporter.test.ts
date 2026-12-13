import { describe, it, expect, vi, beforeEach, afterEach, onTestFinished, type MockInstance } from 'vitest';
import { TestExecutionReporter, type BatchProgress } from '../../packages/core/src/runner/test-execution-reporter.js';
import { childIdOf, type BatchEntryOutcome } from '../../packages/core/src/runner/batch-outcome.js';
import type { TestItem } from '../../packages/core/src/types/adapters.js';
import { TestStatus } from '../../packages/core/src/types/test-info.js';
import { type EventOptions, makeEvent, makeProject, makeTestItem } from '../utils/factories.js';

function outcomeOf(test: TestItem, status: TestStatus): BatchEntryOutcome {
    return { test, status, duration: 1, unreported: false };
}

describe('TestExecutionReporter batch progress', () => {
    let reporter: TestExecutionReporter;
    let consoleSpy: MockInstance<typeof console.log>;

    /** The blocks printed for finished batches with this name */
    function printedBatches(batchName: string): string[] {
        return consoleSpy.mock.calls
            .map(([message]) => message as unknown)
            .filter((message): message is string => typeof message === 'string' && message.includes(batchName));
    }

    function startBatch(tests: TestItem[], { repeatEach = 1 } = {}): BatchProgress {
        return reporter.startBatch('Batch 1', tests, [makeProject('chrome', { repeatEach })]);
    }

    function begin(progress: BatchProgress, options: Omit<EventOptions, 'type'>) {
        progress.event(makeEvent({ ...options, type: 'begin' }));
    }

    function end(progress: BatchProgress, options: Omit<EventOptions, 'type'>) {
        progress.event(makeEvent({ ...options, type: 'end' }));
    }

    beforeEach(() => {
        vi.useFakeTimers();
        reporter = new TestExecutionReporter();
        consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    });

    afterEach(() => {
        reporter.printSummary([]);
        vi.useRealTimers();
    });

    it('persists the batch as a block with its entries and children', () => {
        const test = makeTestItem('checkout');
        const progress = startBatch([test]);

        begin(progress, { testId: 'checkout', title: 'sub-1' });
        vi.advanceTimersByTime(1000);
        begin(progress, { testId: 'checkout', title: 'sub-2' });
        vi.advanceTimersByTime(1000);
        end(progress, { testId: 'checkout', title: 'sub-1' });
        end(progress, { testId: 'checkout', title: 'sub-2', ok: false });
        progress.finish(true, [outcomeOf(test, TestStatus.Passed)]);

        const [output] = printedBatches('Batch 1');
        expect(output).toMatch(/✓.* Batch 1 — /);
        expect(output).toMatch(/└─ .*✓.* checkout — /);
        expect(output).toMatch(/└─ .*✓.* \[chrome\] tests\/foo.spec.ts > sub-1 — /);
        expect(output).toMatch(/└─ .*✗.* \[chrome\] tests\/foo.spec.ts > sub-2 — /);
        expect(output).not.toContain(childIdOf(makeEvent({ testId: 'checkout', title: 'sub-1' })));
    });

    it('pauses the entry timer while no child runs and resumes it on the next child', () => {
        const test = makeTestItem('checkout');
        const progress = startBatch([test]);

        begin(progress, { testId: 'checkout', title: 'sub-1' });
        vi.advanceTimersByTime(2000);
        end(progress, { testId: 'checkout', title: 'sub-1' });
        vi.advanceTimersByTime(1000);
        begin(progress, { testId: 'checkout', title: 'sub-2' });
        vi.advanceTimersByTime(3000);
        end(progress, { testId: 'checkout', title: 'sub-2' });
        progress.finish(true, [outcomeOf(test, TestStatus.Passed)]);

        const [output] = printedBatches('Batch 1');
        expect(output).toMatch(/checkout — 5\.0s/);
    });

    it('keeps the entry timer running while two children overlap', () => {
        const test = makeTestItem('checkout');
        const progress = startBatch([test]);

        begin(progress, { testId: 'checkout', title: 'sub-1' });
        vi.advanceTimersByTime(1000);
        begin(progress, { testId: 'checkout', title: 'sub-2' });
        vi.advanceTimersByTime(2000);
        end(progress, { testId: 'checkout', title: 'sub-1' });
        vi.advanceTimersByTime(1000);
        end(progress, { testId: 'checkout', title: 'sub-2' });
        progress.finish(true, [outcomeOf(test, TestStatus.Passed)]);

        const [output] = printedBatches('Batch 1');
        expect(output).toMatch(/checkout — 4\.0s/);
    });

    it('shows a child for each repeat run, numbering the repeats', () => {
        const test = makeTestItem('foo');
        const progress = startBatch([test], { repeatEach: 2 });

        begin(progress, { testId: 'foo', repeatEachIndex: 0 });
        begin(progress, { testId: 'foo', repeatEachIndex: 1 });
        progress.finish(true, [outcomeOf(test, TestStatus.Passed)]);

        const [output] = printedBatches('Batch 1');
        expect(output).toContain('> foo (1/2)');
        expect(output).toContain('> foo (2/2)');
    });

    it('renames the child for a retry instead of adding one, and settles it on its last attempt', () => {
        const test = makeTestItem('foo');
        const progress = startBatch([test]);

        begin(progress, { testId: 'foo', retries: 1 });
        end(progress, { testId: 'foo', retries: 1, ok: false });
        vi.advanceTimersByTime(1000);
        begin(progress, { testId: 'foo', retry: 1, retries: 1 });
        end(progress, { testId: 'foo', retry: 1, retries: 1 });
        progress.finish(true, [outcomeOf(test, TestStatus.Passed)]);

        const [output] = printedBatches('Batch 1');
        expect(output.match(/> foo/g)).toHaveLength(1);
        expect(output).toMatch(/└─ .*✓.* \[chrome\] tests\/foo.spec.ts > foo \(retry: 1\) — 1\.0s/);
    });

    it('keeps the first result of a child settled twice', () => {
        const test = makeTestItem('foo');
        const progress = startBatch([test]);

        begin(progress, { testId: 'foo' });
        end(progress, { testId: 'foo' });
        end(progress, { testId: 'foo', ok: false });
        progress.finish(false, [outcomeOf(test, TestStatus.Failed)]);

        const [output] = printedBatches('Batch 1');
        expect(output).toMatch(/└─ .*✓.* \[chrome\] tests\/foo.spec.ts > foo — /);
    });

    it('shows a child still running at the end as failed', () => {
        const test = makeTestItem('foo');
        const progress = startBatch([test]);

        begin(progress, { testId: 'foo', retries: 1 });
        end(progress, { testId: 'foo', retries: 1, ok: false });
        vi.advanceTimersByTime(1000);
        progress.finish(false, [outcomeOf(test, TestStatus.Failed)]);

        const [output] = printedBatches('Batch 1');
        expect(output).toMatch(/└─ .*✗.* \[chrome\] tests\/foo.spec.ts > foo — 1\.0s/);
    });

    it('shows each entry by its outcome, and an entry without one as failed', () => {
        const passed = makeTestItem('passed');
        const failed = makeTestItem('failed');
        const unsaved = makeTestItem('unsaved');
        const progress = startBatch([passed, failed, unsaved]);

        progress.finish(false, [outcomeOf(passed, TestStatus.Passed), outcomeOf(failed, TestStatus.Failed)]);

        const [output] = printedBatches('Batch 1');
        expect(output).toMatch(/✗.* Batch 1 — /);
        expect(output).toMatch(/└─ .*✓.* passed — /);
        expect(output).toMatch(/└─ .*✗.* failed — /);
        expect(output).toMatch(/└─ .*✗.* unsaved — /);
    });

    it('ignores events of a test outside the batch and a second finish', () => {
        const test = makeTestItem('foo');
        const progress = startBatch([test]);

        begin(progress, { testId: 'other' });
        progress.finish(true, [outcomeOf(test, TestStatus.Passed)]);
        progress.finish(true, [outcomeOf(test, TestStatus.Passed)]);

        const batches = printedBatches('Batch 1');
        expect(batches).toHaveLength(1);
        expect(batches[0]).not.toContain('other');
    });
});

describe('TestExecutionReporter summary', () => {
    it('counts passed and failed outcomes and lists the failed tests', () => {
        const reporter = new TestExecutionReporter();
        const consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
        onTestFinished(() => {
            consoleSpy.mockRestore();
        });
        const passed = makeTestItem('passed');
        const failed = makeTestItem('failed');

        reporter.printSummary([outcomeOf(passed, TestStatus.Passed), outcomeOf(failed, TestStatus.Failed)]);

        const [[summary]] = consoleSpy.mock.calls;
        expect(summary).toContain('Succeed: 1');
        expect(summary).toContain('Failed: 1');
        expect(summary).toContain('- failed');
        expect(summary).not.toContain('- passed');
    });
});
