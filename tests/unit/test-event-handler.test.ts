import { describe, it, expect, vi } from 'vitest';
import { PlaywrightTestEventHandler } from '../../packages/core/src/runner/test-event-handler.js';
import type { Adapter } from '../../packages/core/src/adapters/adapter.js';
import { EMPTY_TEST_HISTORY } from '../../packages/core/src/adapters/result-recording.js';
import { TestExecutionReporter } from '../../packages/core/src/runner/test-execution-reporter.js';
import { TestStatus } from '../../packages/core/src/types/test-info.js';
import { BatchOutcome } from '../../packages/core/src/runner/batch-outcome.js';
import { deferred } from '../utils/deferred.js';
import { type EventOptions, makeConfig, makeEvent, makeProject, makeTestItem } from '../utils/factories.js';

/** A config with the given projects, each repeated `repeatEach` times */
function makeHandlerConfig({
    repeatEach = 1,
    projects = ['chrome'],
}: { repeatEach?: number; projects?: string[] } = {}) {
    return makeConfig({ projects: projects.map((name) => makeProject(name, { repeatEach })) });
}

function makeHandler() {
    const adapter = { recordTestResult: vi.fn().mockResolvedValue(undefined) } as unknown as Adapter;
    const reporter = new TestExecutionReporter();
    const rows = {
        batchFinished: vi.spyOn(reporter, 'batchFinished').mockImplementation(() => {}),
        entryFinished: vi.spyOn(reporter, 'entryFinished').mockImplementation(() => {}),
        childStarted: vi.spyOn(reporter, 'childStarted').mockImplementation(() => {}),
        childSettled: vi.spyOn(reporter, 'childSettled').mockImplementation(() => {}),
    };
    const handler = new PlaywrightTestEventHandler(
        { runId: 'run-id', shardId: 'shard', outputFolder: '', heartbeatInterval: 15_000, heartbeatTimeout: 60_000 },
        adapter,
        reporter,
    );
    return { handler, adapter, reporter, rows };
}

/** The test and report row of the result the handler saved, recorded on a test with no history */
function savedResult(adapter: Adapter) {
    const [[, test, record]] = vi.mocked(adapter.recordTestResult).mock.calls;
    return { test, report: record(EMPTY_TEST_HISTORY).report };
}

/** Sends a begin + end pair for one Playwright test result. */
function report(onData: (data: string, isError: boolean) => void, options: Omit<EventOptions, 'type'>) {
    onData(JSON.stringify(makeEvent({ ...options, type: 'begin' })), false);
    onData(JSON.stringify(makeEvent({ ...options, type: 'end' })), false);
}

describe('PlaywrightTestEventHandler — reporter', () => {
    it('shows a child for each repeat run, numbering the repeats', () => {
        const { handler, rows } = makeHandler();
        const { onData } = handler.init([makeTestItem('foo')], makeHandlerConfig({ repeatEach: 2 }), 'Batch 1');

        report(onData, { testId: 'foo', repeatEachIndex: 0 });
        report(onData, { testId: 'foo', repeatEachIndex: 1 });

        const displayNames = rows.childStarted.mock.calls.map(([_test, _childId, displayName]) => displayName);
        expect(displayNames).toEqual([expect.stringContaining('(1/2)'), expect.stringContaining('(2/2)')]);
    });

    it('starts a retry as the same child, naming the retry', () => {
        const { handler, rows } = makeHandler();
        const { onData } = handler.init([makeTestItem('foo')], makeHandlerConfig(), 'Batch 1');

        report(onData, { testId: 'foo', retries: 1, ok: false });
        report(onData, { testId: 'foo', retry: 1, retries: 1 });

        const [[, firstChildId], [, retryChildId, retryName]] = rows.childStarted.mock.calls;
        expect(retryChildId).toBe(firstChildId);
        expect(retryName).toContain('(retry: 1)');
        expect(rows.childSettled).toHaveBeenCalledExactlyOnceWith(expect.anything(), firstChildId, true);
    });

    it('settles a child on its last attempt', () => {
        const { handler, rows } = makeHandler();
        const { onData } = handler.init([makeTestItem('foo')], makeHandlerConfig(), 'Batch 1');

        report(onData, { testId: 'foo', ok: false });

        const [[, childId]] = rows.childStarted.mock.calls;
        expect(rows.childSettled).toHaveBeenCalledExactlyOnceWith(
            expect.objectContaining({ testId: 'foo' }),
            childId,
            false,
        );
    });

    it('reports an event it cannot parse and one of a test outside the batch', () => {
        const { handler, reporter } = makeHandler();
        const errorSpy = vi.spyOn(reporter, 'error').mockImplementation(() => {});
        const { onData } = handler.init([makeTestItem('foo')], makeHandlerConfig(), 'Batch 1');

        onData('not json', false);
        onData(JSON.stringify(makeEvent({ testId: 'other', type: 'begin' })), false);

        expect(errorSpy).toHaveBeenCalledWith('Failed to parse test report event');
        expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('other'));
    });
});

describe('PlaywrightTestEventHandler — exit', () => {
    it('saves each test once with its outcome, finishes its entry and returns the outcomes', async () => {
        const { handler, adapter, rows } = makeHandler();
        const passed = makeTestItem('passed');
        const failed = makeTestItem('failed');
        const { onData, onExit } = handler.init([passed, failed], makeHandlerConfig(), 'Batch 1');

        report(onData, { testId: 'passed' });
        report(onData, { testId: 'failed', ok: false });
        const result = await onExit(1);

        expect(adapter.recordTestResult).toHaveBeenCalledTimes(2);
        const saved = vi
            .mocked(adapter.recordTestResult)
            .mock.calls.map(([, test, record]) => [test.testId, record(EMPTY_TEST_HISTORY).report]);
        expect(Object.fromEntries(saved)).toEqual({
            passed: expect.objectContaining({ status: TestStatus.Passed, duration: 100 }),
            failed: expect.objectContaining({ status: TestStatus.Failed, duration: 100 }),
        });
        expect(result).toEqual({
            outcomes: [
                expect.objectContaining({ test: passed, status: TestStatus.Passed }),
                expect.objectContaining({ test: failed, status: TestStatus.Failed }),
            ],
        });
        expect(rows.entryFinished).toHaveBeenCalledWith(passed, true);
        expect(rows.entryFinished).toHaveBeenCalledWith(failed, false);
        expect(rows.batchFinished).toHaveBeenCalledExactlyOnceWith('Batch 1', true);
    });

    it('saves a test that did not report every run as failed, logging the exit code', async () => {
        const { handler, adapter, reporter, rows } = makeHandler();
        const errorSpy = vi.spyOn(reporter, 'error').mockImplementation(() => {});
        const test = makeTestItem('partial');
        const { onData, onExit } = handler.init([test], makeHandlerConfig({ repeatEach: 2 }), 'Batch 1');

        // Repeat 0 is still running and repeat 1 never starts when Playwright exits
        onData(JSON.stringify(makeEvent({ testId: 'partial', type: 'begin' })), false);
        const result = await onExit(137);

        expect(adapter.recordTestResult).toHaveBeenCalledTimes(1);
        expect(savedResult(adapter)).toEqual({
            test,
            report: expect.objectContaining({ status: TestStatus.Failed }),
        });
        expect(result).toEqual({ outcomes: [expect.objectContaining({ unreported: true })] });
        expect(errorSpy).toHaveBeenCalledWith(expect.stringMatching(/partial.*code 137/));
        const [[, childId]] = rows.childStarted.mock.calls;
        expect(rows.childSettled).toHaveBeenCalledExactlyOnceWith(test, childId, false);
        expect(rows.entryFinished).toHaveBeenCalledExactlyOnceWith(test, false);
        expect(rows.batchFinished).toHaveBeenCalledExactlyOnceWith('Batch 1', false);
    });

    it('saves the tests as failed and returns the error Playwright did not start with, logging it', async () => {
        const { handler, adapter, reporter, rows } = makeHandler();
        const errorSpy = vi.spyOn(reporter, 'error').mockImplementation(() => {});
        const error = new Error('spawn failed');
        const { onExit } = handler.init([makeTestItem('foo')], makeHandlerConfig(), 'Batch 1');

        const result = await onExit(null, error);

        expect(savedResult(adapter).report).toEqual(expect.objectContaining({ status: TestStatus.Failed }));
        expect(result).toEqual({ outcomes: [expect.objectContaining({ status: TestStatus.Failed })], error });
        expect(errorSpy).toHaveBeenCalledWith(expect.stringMatching(/foo did not run.*spawn failed/));
        expect(rows.batchFinished).toHaveBeenCalledExactlyOnceWith('Batch 1', false);
    });

    it('waits for every save, returns only the saved outcomes and the save error', async () => {
        const { handler, adapter, rows } = makeHandler();
        const saveError = new Error('storage down');
        const lost = makeTestItem('lost');
        const saved = makeTestItem('saved');
        const slowSave = deferred();
        vi.mocked(adapter.recordTestResult).mockImplementation((_runId, test) =>
            test.testId === 'lost' ? Promise.reject(saveError) : slowSave.promise,
        );
        const { onData, onExit } = handler.init([lost, saved], makeHandlerConfig(), 'Batch 1');
        report(onData, { testId: 'lost' });
        report(onData, { testId: 'saved' });

        const exit = onExit(0);
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(rows.batchFinished).not.toHaveBeenCalled();
        slowSave.resolve();
        const result = await exit;

        expect(result).toEqual({ outcomes: [expect.objectContaining({ test: saved })], error: saveError });
        expect(rows.entryFinished).toHaveBeenCalledExactlyOnceWith(saved, true);
        expect(rows.batchFinished).toHaveBeenCalledExactlyOnceWith('Batch 1', false);
    });

    it('fails the batch and returns the error when the outcome cannot be decided', async () => {
        const { handler, adapter, rows } = makeHandler();
        const finishError = new Error('broken outcome');
        vi.spyOn(BatchOutcome.prototype, 'finish').mockImplementationOnce(() => {
            throw finishError;
        });
        const { onExit } = handler.init([makeTestItem('foo')], makeHandlerConfig(), 'Batch 1');

        const result = await onExit(0);

        expect(result).toEqual({ outcomes: [], error: finishError });
        expect(adapter.recordTestResult).not.toHaveBeenCalled();
        expect(rows.batchFinished).toHaveBeenCalledExactlyOnceWith('Batch 1', false);
    });

    it('returns a thrown value that is not an Error as an Error', async () => {
        const { handler, reporter } = makeHandler();
        vi.spyOn(reporter, 'error').mockImplementation(() => {});
        const { onExit } = handler.init([makeTestItem('foo')], makeHandlerConfig(), 'Batch 1');

        const result = await onExit(null, 'spawn failed');

        expect(result.error).toEqual(new Error('spawn failed'));
    });

    it('returns the save error when Playwright did not start and a result cannot be saved', async () => {
        const { handler, adapter, reporter, rows } = makeHandler();
        vi.spyOn(reporter, 'error').mockImplementation(() => {});
        const saveError = new Error('storage down');
        vi.mocked(adapter.recordTestResult).mockRejectedValue(saveError);
        const { onExit } = handler.init([makeTestItem('foo')], makeHandlerConfig(), 'Batch 1');

        const result = await onExit(null, new Error('spawn failed'));

        expect(result.error).toBe(saveError);
        expect(rows.batchFinished).toHaveBeenCalledExactlyOnceWith('Batch 1', false);
    });
});
