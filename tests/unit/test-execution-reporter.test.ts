import { describe, it, expect, vi, beforeEach, afterEach, onTestFinished, type MockInstance } from 'vitest';
import { TestExecutionReporter } from '../../packages/core/src/runner/test-execution-reporter.js';
import { TestStatus } from '../../packages/core/src/types/test-info.js';
import { makeTestItem } from '../utils/factories.js';

describe('TestExecutionReporter groups', () => {
    let reporter: TestExecutionReporter;
    let consoleSpy: MockInstance<typeof console.log>;

    /** The blocks printed for finished batches with this name */
    function printedBatches(batchName: string): string[] {
        return consoleSpy.mock.calls
            .map(([message]) => message as unknown)
            .filter((message): message is string => typeof message === 'string' && message.includes(batchName));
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

    it('childStarted throws if the entry does not exist', () => {
        const test = makeTestItem('a');
        expect(() => reporter.childStarted(test, 'sub-1', 'sub-1')).toThrow(`Unknown group: ${test.testId}`);
    });

    it('batch persists as multi-line block with all groups and subtests', () => {
        const test = makeTestItem('checkout');

        reporter.batchStarted('Batch 1');
        reporter.entryStarted('Batch 1', test);
        reporter.childStarted(test, 'sub-1', 'sub-1');
        vi.advanceTimersByTime(1000);
        reporter.childStarted(test, 'sub-2', 'sub-2');
        vi.advanceTimersByTime(1000);
        reporter.childSettled(test, 'sub-1', true);
        reporter.childSettled(test, 'sub-2', false);
        reporter.entryFinished(test, true);
        reporter.batchFinished('Batch 1', true);

        const [output] = printedBatches('Batch 1');
        expect(output).toBeDefined();
        expect(output).toMatch(/✓.* Batch 1 — /);
        expect(output).toMatch(/└─ .*✓.* checkout — /);
        expect(output).toMatch(/└─ .*✓.* sub-1 — /);
        expect(output).toMatch(/└─ .*✗.* sub-2 — /);
    });

    it('group timer pauses when no subtests are running and resumes on the next child', () => {
        const test = makeTestItem('checkout');

        reporter.batchStarted('Batch 1');
        reporter.entryStarted('Batch 1', test);

        reporter.childStarted(test, 'sub-1', 'sub-1');
        vi.advanceTimersByTime(2000);
        reporter.childSettled(test, 'sub-1', true);

        // Idle 1s — should NOT count
        vi.advanceTimersByTime(1000);

        reporter.childStarted(test, 'sub-2', 'sub-2');
        vi.advanceTimersByTime(3000);
        reporter.childSettled(test, 'sub-2', true);

        reporter.entryFinished(test, true);
        reporter.batchFinished('Batch 1', true);

        // Group elapsed should be ~5s (2s + 3s), not 6s
        const [output] = printedBatches('Batch 1');
        expect(output).toContain('5.0s');
    });

    it('two overlapping subtests keep the group timer running continuously', () => {
        const test = makeTestItem('checkout');

        reporter.batchStarted('Batch 1');
        reporter.entryStarted('Batch 1', test);
        reporter.childStarted(test, 'sub-1', 'sub-1');
        vi.advanceTimersByTime(1000);
        reporter.childStarted(test, 'sub-2', 'sub-2');
        vi.advanceTimersByTime(2000);
        reporter.childSettled(test, 'sub-1', true);
        vi.advanceTimersByTime(1000);
        reporter.childSettled(test, 'sub-2', true);

        reporter.entryFinished(test, true);
        reporter.batchFinished('Batch 1', true);

        // Group timer ran continuously 0→4s = 4.0s
        const [output] = printedBatches('Batch 1');
        expect(output).toContain('4.0s');
    });

    it('a retry renames the running child instead of adding one', () => {
        const test = makeTestItem('checkout');

        reporter.batchStarted('Batch 1');
        reporter.entryStarted('Batch 1', test);
        reporter.childStarted(test, 'sub-1', 'first attempt');
        reporter.childStarted(test, 'sub-1', 'retry attempt');
        reporter.entryFinished(test, false);
        reporter.batchFinished('Batch 1', true);

        const [output] = printedBatches('Batch 1');
        expect(output).toContain('retry attempt');
        expect(output).not.toContain('first attempt');
    });

    it('shows a settled child by its display name, not its key', () => {
        const test = makeTestItem('checkout');
        const childId = JSON.stringify(['checkout', 'chrome', 0, 'checkout']);

        reporter.batchStarted('Batch 1');
        reporter.entryStarted('Batch 1', test);
        reporter.childStarted(test, childId, '[chrome] checkout.spec.ts > checkout');
        reporter.childSettled(test, childId, true);
        reporter.entryFinished(test, true);
        reporter.batchFinished('Batch 1', true);

        const [output] = printedBatches('Batch 1');
        expect(output).toContain('[chrome] checkout.spec.ts > checkout');
        expect(output).not.toContain(childId);
    });

    it('keeps the first result of a child settled twice', () => {
        const test = makeTestItem('checkout');

        reporter.batchStarted('Batch 1');
        reporter.entryStarted('Batch 1', test);
        reporter.childStarted(test, 'sub-1', 'sub-1');
        reporter.childSettled(test, 'sub-1', true);
        reporter.childSettled(test, 'sub-1', false);
        reporter.entryFinished(test, false);
        reporter.batchFinished('Batch 1', false);

        const [output] = printedBatches('Batch 1');
        expect(output).toMatch(/└─ .*✓.* sub-1 — /);
    });

    it('failed batch persists a red line', () => {
        const test = makeTestItem('checkout');

        reporter.batchStarted('Batch 1');
        reporter.entryStarted('Batch 1', test);
        reporter.childStarted(test, 'sub-1', 'sub-1');
        vi.advanceTimersByTime(1000);
        reporter.childSettled(test, 'sub-1', false);
        reporter.entryFinished(test, false);
        reporter.batchFinished('Batch 1', false);

        const [output] = printedBatches('Batch 1');
        expect(output).toMatch(/✗.*Batch 1/);
    });

    it('ignores a second batchStarted or entryStarted with the same name', () => {
        const test = makeTestItem('checkout');
        reporter.batchStarted('Batch 1');
        reporter.entryStarted('Batch 1', test);
        reporter.batchStarted('Batch 1');
        reporter.entryStarted('Batch 1', test);

        reporter.entryFinished(test, true);
        reporter.batchFinished('Batch 1', true);

        const batches = printedBatches('Batch 1');
        expect(batches).toHaveLength(1);
        expect(batches[0].match(/checkout/g)).toHaveLength(1);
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

        reporter.printSummary([
            { test: passed, status: TestStatus.Passed, duration: 1, unreported: false, childIds: [] },
            { test: failed, status: TestStatus.Failed, duration: 1, unreported: false, childIds: [] },
        ]);

        const [[summary]] = consoleSpy.mock.calls;
        expect(summary).toContain('Succeed: 1');
        expect(summary).toContain('Failed: 1');
        expect(summary).toContain('- failed');
        expect(summary).not.toContain('- passed');
    });
});
