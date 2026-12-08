import { describe, it, expect, vi } from 'vitest';
import { PlaywrightTestEventHandler } from '../../packages/core/src/runner/test-event-handler.js';
import type { Adapter } from '../../packages/core/src/adapters/adapter.js';
import { EMPTY_TEST_HISTORY } from '../../packages/core/src/adapters/result-recording.js';
import { TestExecutionReporter } from '../../packages/core/src/runner/test-execution-reporter.js';
import { TestStatus } from '../../packages/core/src/types/test-info.js';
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
    vi.spyOn(reporter, 'addBatch').mockImplementation(() => {});
    // Like the real reporter, observe the promises so failed tests don't surface as unhandled rejections
    vi.spyOn(reporter, 'addGroup').mockImplementation((_batchName, _test, run) => void run.catch(() => {}));
    const addTestSpy = vi
        .spyOn(reporter, 'addTest')
        .mockImplementation((_test, _subId, _displayName, run) => void run.catch(() => {}));
    const handler = new PlaywrightTestEventHandler(
        { runId: 'run-id', shardId: 'shard', outputFolder: '', heartbeatInterval: 15_000, heartbeatTimeout: 60_000 },
        adapter,
        reporter,
    );
    return { handler, adapter, reporter, addTestSpy };
}

/** The test and report row of the result the handler saved, recorded on a test with no history */
function savedResult(adapter: Adapter) {
    const [[, test, record]] = vi.mocked(adapter.recordTestResult).mock.calls;
    return { test, report: record(EMPTY_TEST_HISTORY).report };
}

/** The promise the reporter uses to show the group as passed or failed in the shard summary. */
function groupOutcome(reporter: TestExecutionReporter, testId: string): Promise<unknown> {
    const call = vi.mocked(reporter.addGroup).mock.calls.find(([, test]) => test.testId === testId);
    return call![2];
}

/** Sends a begin + end pair for one Playwright test result. */
function report(onData: (data: string, isError: boolean) => void, options: Omit<EventOptions, 'type'>) {
    onData(JSON.stringify(makeEvent({ ...options, type: 'begin' })), false);
    onData(JSON.stringify(makeEvent({ ...options, type: 'end' })), false);
}

describe('PlaywrightTestEventHandler — reporter', () => {
    it('shows a child for each repeat run, numbering the repeats', () => {
        const { handler, addTestSpy } = makeHandler();
        const { onData } = handler.init([makeTestItem('foo')], makeHandlerConfig({ repeatEach: 2 }), 'Batch 1');

        report(onData, { testId: 'foo', repeatEachIndex: 0 });
        report(onData, { testId: 'foo', repeatEachIndex: 1 });

        const displayNames = addTestSpy.mock.calls.map(([_test, _subId, displayName]) => displayName);
        expect(displayNames).toEqual([expect.stringContaining('(1/2)'), expect.stringContaining('(2/2)')]);
    });

    it('renames the child on a retry instead of showing it twice', () => {
        const { handler, reporter, addTestSpy } = makeHandler();
        const renameSpy = vi.spyOn(reporter, 'updateTestDisplayName').mockImplementation(() => {});
        const { onData } = handler.init([makeTestItem('foo')], makeHandlerConfig(), 'Batch 1');

        report(onData, { testId: 'foo', retries: 1, ok: false });
        report(onData, { testId: 'foo', retry: 1, retries: 1 });

        expect(addTestSpy).toHaveBeenCalledTimes(1);
        expect(renameSpy).toHaveBeenCalledWith('foo', expect.any(String), expect.stringContaining('(retry: 1)'));
    });

    it('settles a child on its last attempt', async () => {
        const { handler, addTestSpy } = makeHandler();
        const { onData } = handler.init([makeTestItem('foo')], makeHandlerConfig(), 'Batch 1');

        report(onData, { testId: 'foo', ok: false });

        const [[, , , childRun]] = addTestSpy.mock.calls;
        await expect(childRun).rejects.toBeUndefined();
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
    it('saves each test once with its outcome and settles its group', async () => {
        const { handler, adapter, reporter } = makeHandler();
        const passed = makeTestItem('passed');
        const failed = makeTestItem('failed');
        const { onData, onExit } = handler.init([passed, failed], makeHandlerConfig(), 'Batch 1');

        report(onData, { testId: 'passed' });
        report(onData, { testId: 'failed', ok: false });
        const allReported = await onExit(1);

        expect(allReported).toBe(true);
        expect(adapter.recordTestResult).toHaveBeenCalledTimes(2);
        const saved = vi
            .mocked(adapter.recordTestResult)
            .mock.calls.map(([, test, record]) => [test.testId, record(EMPTY_TEST_HISTORY).report]);
        expect(Object.fromEntries(saved)).toEqual({
            passed: expect.objectContaining({ status: TestStatus.Passed, duration: 100 }),
            failed: expect.objectContaining({ status: TestStatus.Failed, duration: 100 }),
        });
        await expect(groupOutcome(reporter, 'passed')).resolves.toBeUndefined();
        await expect(groupOutcome(reporter, 'failed')).rejects.toBeUndefined();
    });

    it('saves a test that did not report every run as failed, logging the exit code', async () => {
        const { handler, adapter, reporter, addTestSpy } = makeHandler();
        const errorSpy = vi.spyOn(reporter, 'error').mockImplementation(() => {});
        const test = makeTestItem('partial');
        const { onData, onExit } = handler.init([test], makeHandlerConfig({ repeatEach: 2 }), 'Batch 1');

        // Repeat 0 is still running and repeat 1 never starts when Playwright exits
        onData(JSON.stringify(makeEvent({ testId: 'partial', type: 'begin' })), false);
        const allReported = await onExit(137);

        expect(allReported).toBe(false);
        expect(adapter.recordTestResult).toHaveBeenCalledTimes(1);
        expect(savedResult(adapter)).toEqual({
            test,
            report: expect.objectContaining({ status: TestStatus.Failed }),
        });
        expect(errorSpy).toHaveBeenCalledWith(expect.stringMatching(/partial.*code 137/));
        const [[, , , childRun]] = addTestSpy.mock.calls;
        await expect(childRun).rejects.toBeUndefined();
        await expect(groupOutcome(reporter, 'partial')).rejects.toBeUndefined();
    });
});
