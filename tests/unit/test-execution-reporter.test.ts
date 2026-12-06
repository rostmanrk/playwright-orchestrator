import { describe, it, expect, vi, beforeEach, afterEach, type MockInstance } from 'vitest';
import { TestExecutionReporter } from '../../packages/core/src/runner/test-execution-reporter.js';
import { deferred } from '../utils/deferred.js';
import { makeTestItem } from '../utils/factories.js';

/** Lets the reporter's `then`/`catch` handlers run for promises that just settled */
async function flushPromises() {
    // A rejection passes through `then` before `catch` handles it, so it takes two microtasks
    await Promise.resolve();
    await Promise.resolve();
}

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
        reporter.printSummary();
        vi.useRealTimers();
    });

    it('addTest throws if group does not exist', () => {
        const test = makeTestItem('a');
        const { promise } = deferred();
        expect(() => reporter.addTest(test, 'sub-1', 'sub-1', promise)).toThrow(`Unknown group: ${test.testId}`);
    });

    it('batch persists as multi-line block with all groups and subtests', async () => {
        const batch = deferred();
        const group = deferred();
        const child1 = deferred();
        const child2 = deferred();
        const test = makeTestItem('checkout');

        reporter.addBatch('Batch 1', batch.promise);
        reporter.addGroup('Batch 1', test, group.promise);
        reporter.addTest(test, 'sub-1', 'sub-1', child1.promise);
        vi.advanceTimersByTime(1000);
        reporter.addTest(test, 'sub-2', 'sub-2', child2.promise);
        vi.advanceTimersByTime(1000);
        child1.resolve();
        await flushPromises();
        child2.reject(new Error('fail'));
        await flushPromises();

        group.resolve();
        await flushPromises();

        batch.resolve();
        await flushPromises();

        const [output] = printedBatches('Batch 1');
        expect(output).toBeDefined();
        expect(output).toMatch(/✓.* Batch 1 — /);
        expect(output).toMatch(/└─ .*✓.* checkout — /);
        expect(output).toMatch(/└─ .*✓.* sub-1 — /);
        expect(output).toMatch(/└─ .*✗.* sub-2 — /);
    });

    it('group timer pauses when no subtests are running and resumes on the next addTest', async () => {
        const batch = deferred();
        const group = deferred();
        const child1 = deferred();
        const child2 = deferred();
        const test = makeTestItem('checkout');

        reporter.addBatch('Batch 1', batch.promise);
        reporter.addGroup('Batch 1', test, group.promise);

        reporter.addTest(test, 'sub-1', 'sub-1', child1.promise);
        vi.advanceTimersByTime(2000);
        child1.resolve();
        await flushPromises();

        // Idle 1s — should NOT count
        vi.advanceTimersByTime(1000);

        reporter.addTest(test, 'sub-2', 'sub-2', child2.promise);
        vi.advanceTimersByTime(3000);
        child2.resolve();
        await flushPromises();

        group.resolve();
        await flushPromises();

        batch.resolve();
        await flushPromises();

        // Group elapsed should be ~5s (2s + 3s), not 6s
        const [output] = printedBatches('Batch 1');
        expect(output).toContain('5.0s');
    });

    it('two overlapping subtests keep the group timer running continuously', async () => {
        const batch = deferred();
        const group = deferred();
        const child1 = deferred();
        const child2 = deferred();
        const test = makeTestItem('checkout');

        reporter.addBatch('Batch 1', batch.promise);
        reporter.addGroup('Batch 1', test, group.promise);
        reporter.addTest(test, 'sub-1', 'sub-1', child1.promise);
        vi.advanceTimersByTime(1000);
        reporter.addTest(test, 'sub-2', 'sub-2', child2.promise);
        vi.advanceTimersByTime(2000);
        child1.resolve();
        await flushPromises();
        vi.advanceTimersByTime(1000);
        child2.resolve();
        await flushPromises();

        group.resolve();
        await flushPromises();

        batch.resolve();
        await flushPromises();

        // Group timer ran continuously 0→4s = 4.0s
        const [output] = printedBatches('Batch 1');
        expect(output).toContain('4.0s');
    });

    it('failed batch persists a red line', async () => {
        const batch = deferred();
        const group = deferred();
        const child = deferred();
        const test = makeTestItem('checkout');

        reporter.addBatch('Batch 1', batch.promise);
        reporter.addGroup('Batch 1', test, group.promise);
        reporter.addTest(test, 'sub-1', 'sub-1', child.promise);
        vi.advanceTimersByTime(1000);
        child.reject();
        await flushPromises();
        group.reject(new Error('fail'));
        await flushPromises();
        batch.reject(new Error('oops'));
        await flushPromises();

        const [output] = printedBatches('Batch 1');
        expect(output).toMatch(/✗.*Batch 1/);
    });

    it('ignores a second addBatch or addGroup with the same name', async () => {
        const test = makeTestItem('checkout');
        const firstBatch = deferred();
        const secondBatch = deferred();
        const firstGroup = deferred();
        const secondGroup = deferred();
        reporter.addBatch('Batch 1', firstBatch.promise);
        reporter.addBatch('Batch 1', secondBatch.promise);
        reporter.addGroup('Batch 1', test, firstGroup.promise);
        reporter.addGroup('Batch 1', test, secondGroup.promise);

        // Settling the ignored promises neither finishes the batch nor counts the group
        secondGroup.resolve();
        secondBatch.resolve();
        await flushPromises();
        expect(printedBatches('Batch 1')).toHaveLength(0);

        firstGroup.resolve();
        await flushPromises();
        firstBatch.resolve();
        await flushPromises();
        const batches = printedBatches('Batch 1');
        expect(batches).toHaveLength(1);
        expect(batches[0].match(/checkout/g)).toHaveLength(1);

        consoleSpy.mockClear();
        reporter.printSummary();
        expect(consoleSpy.mock.calls[0][0]).toContain('Succeed: 1');
    });
});
