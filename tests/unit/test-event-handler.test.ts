import { describe, it, expect, vi } from 'vitest';
import { PlaywrightTestEventHandler } from '../../packages/core/src/runner/test-event-handler.js';
import { Grouping } from '../../packages/core/src/types/adapters.js';
import type { Adapter } from '../../packages/core/src/adapters/adapter.js';
import { EMPTY_TEST_HISTORY } from '../../packages/core/src/adapters/result-recording.js';
import { TestExecutionReporter } from '../../packages/core/src/runner/test-execution-reporter.js';
import { TestStatus } from '../../packages/core/src/types/test-info.js';
import { makeConfig, makeProject, makeTestItem } from '../utils/factories.js';

/** A config with the given projects, each repeated `repeatEach` times */
function makeHandlerConfig({
    repeatEach = 1,
    projects = ['chrome'],
    grouping = Grouping.Project,
}: { repeatEach?: number; projects?: string[]; grouping?: Grouping } = {}) {
    return makeConfig({
        projects: projects.map((name) => makeProject(name, { repeatEach })),
        options: { grouping },
    });
}

interface EventOptions {
    testId: string;
    /** Defaults to `testId` */
    title?: string;
    /** Defaults to `[title]` */
    titlePath?: string[];
    repeatEachIndex?: number;
    retry?: number;
    retries?: number;
    ok?: boolean;
    type?: 'begin' | 'end';
    project?: string;
    /** Defaults to `passed` when ok, `failed` otherwise */
    status?: string;
}

function makeEvent({
    testId,
    title = testId,
    titlePath = [title],
    repeatEachIndex = 0,
    retry = 0,
    retries = 0,
    ok = true,
    type = 'end',
    project = 'chrome',
    status = ok ? 'passed' : 'failed',
}: EventOptions) {
    return {
        type,
        project,
        test: {
            testId,
            title,
            titlePath,
            repeatEachIndex,
            retries,
            ok,
            annotations: [],
            tags: [],
            timeout: 5000,
            location: { line: 5, column: 1 },
        },
        result: {
            duration: 100,
            status,
            retry,
            error: undefined,
        },
    };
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

describe('PlaywrightTestEventHandler — repeatEach', () => {
    it('creates a separate subTest entry for each repeat run', () => {
        const { handler, addTestSpy } = makeHandler();
        const test = makeTestItem('foo');
        const { onData } = handler.init([test], makeHandlerConfig({ repeatEach: 2 }), 'Batch 1');

        report(onData, { testId: 'foo', repeatEachIndex: 0 });
        report(onData, { testId: 'foo', repeatEachIndex: 1 });

        expect(addTestSpy).toHaveBeenCalledTimes(2);
        const displayNames = addTestSpy.mock.calls.map(([_test, _subId, displayName]) => displayName);
        expect(displayNames[0]).not.toContain('repeat');
        expect(displayNames[1]).toContain('2/2');
    });

    it('saves the result once after all repeat runs finish', async () => {
        const { handler, adapter } = makeHandler();
        const test = makeTestItem('bar');
        const { onData, onExit } = handler.init([test], makeHandlerConfig({ repeatEach: 2 }), 'Batch 1');

        report(onData, { testId: 'bar', repeatEachIndex: 0 });
        report(onData, { testId: 'bar', repeatEachIndex: 1 });

        await onExit(0);
        expect(adapter.recordTestResult).toHaveBeenCalledTimes(1);
    });
});

describe('PlaywrightTestEventHandler — unreported tests', () => {
    it('saves a test that never reported as failed, using its scheduled ema as duration', async () => {
        const { handler, adapter, reporter } = makeHandler();
        vi.spyOn(reporter, 'error').mockImplementation(() => {});
        const test = makeTestItem('crashed', { ema: 1234 });
        const { onExit } = handler.init([test], makeHandlerConfig(), 'Batch 1');

        const allReported = await onExit(1);

        expect(allReported).toBe(false);
        expect(adapter.recordTestResult).toHaveBeenCalledTimes(1);
        expect(savedResult(adapter)).toEqual({
            test,
            report: expect.objectContaining({ status: TestStatus.Failed, duration: 1234 }),
        });
        expect(reporter.error).toHaveBeenCalledWith(expect.stringContaining('crashed'));
    });

    it('saves a partially reported test as failed even if its reported runs passed', async () => {
        const { handler, adapter, reporter } = makeHandler();
        vi.spyOn(reporter, 'error').mockImplementation(() => {});
        const test = makeTestItem('partial');
        const { onData, onExit } = handler.init([test], makeHandlerConfig({ repeatEach: 2 }), 'Batch 1');

        // Only repeat 0 of 2 reports before Playwright exits
        report(onData, { testId: 'partial', repeatEachIndex: 0 });

        const allReported = await onExit(1);

        expect(allReported).toBe(false);
        expect(adapter.recordTestResult).toHaveBeenCalledTimes(1);
        expect(savedResult(adapter).report).toMatchObject({ status: TestStatus.Failed, duration: 100 });
    });

    it('does not save fully reported tests twice', async () => {
        const { handler, adapter, reporter } = makeHandler();
        const errorSpy = vi.spyOn(reporter, 'error').mockImplementation(() => {});
        const test = makeTestItem('done');
        const { onData, onExit } = handler.init([test], makeHandlerConfig(), 'Batch 1');

        report(onData, { testId: 'done' });

        const allReported = await onExit(0);

        expect(allReported).toBe(true);
        expect(adapter.recordTestResult).toHaveBeenCalledTimes(1);
        expect(savedResult(adapter).report.status).toBe(TestStatus.Passed);
        expect(errorSpy).not.toHaveBeenCalled();
    });
});

describe('PlaywrightTestEventHandler — status', () => {
    function makeSerialGroup() {
        return makeTestItem('#serial', { meta: { children: ['first', 'second'] } });
    }

    it('fails a test that failed in one project even if another project reported last and passed', async () => {
        const { handler, adapter, reporter } = makeHandler();
        const test = makeTestItem('multi', { meta: { projects: ['chrome', 'firefox'] } });
        const config = makeHandlerConfig({ projects: ['chrome', 'firefox'], grouping: Grouping.Test });
        const { onData, onExit } = handler.init([test], config, 'Batch 1');

        report(onData, { testId: 'multi', ok: false, project: 'firefox' });
        report(onData, { testId: 'multi', ok: true, project: 'chrome' });
        await onExit(1);

        expect(savedResult(adapter).report.status).toBe(TestStatus.Failed);
        await expect(groupOutcome(reporter, 'multi')).rejects.toBeUndefined();
    });

    it('fails a serial group whose remaining tests were skipped after a failure', async () => {
        const { handler, adapter, reporter } = makeHandler();
        const test = makeSerialGroup();
        const { onData, onExit } = handler.init([test], makeHandlerConfig(), 'Batch 1');

        // Playwright reports the tests skipped after a serial failure with ok() === true
        report(onData, { testId: '#serial', title: 'first', ok: false });
        report(onData, { testId: '#serial', title: 'second', ok: true, status: 'skipped' });
        await onExit(1);

        expect(savedResult(adapter).report.status).toBe(TestStatus.Failed);
        await expect(groupOutcome(reporter, '#serial')).rejects.toBeUndefined();
    });

    it('passes a serial group whose retry passed, waiting for the retry before saving', async () => {
        const { handler, adapter, reporter } = makeHandler();
        const test = makeSerialGroup();
        const { onData, onExit } = handler.init([test], makeHandlerConfig(), 'Batch 1');

        report(onData, { testId: '#serial', title: 'first', retries: 1, ok: false });
        report(onData, { testId: '#serial', title: 'second', retries: 1, ok: true, status: 'skipped' });
        expect(adapter.recordTestResult).not.toHaveBeenCalled();
        report(onData, { testId: '#serial', title: 'first', retry: 1, retries: 1, ok: true });
        report(onData, { testId: '#serial', title: 'second', retry: 1, retries: 1, ok: true });
        await onExit(0);

        expect(adapter.recordTestResult).toHaveBeenCalledTimes(1);
        expect(savedResult(adapter).report).toMatchObject({ status: TestStatus.Passed, duration: 400 });
        await expect(groupOutcome(reporter, '#serial')).resolves.toBeUndefined();
    });

    it('passes a test when at least one repeat passed', async () => {
        const { handler, adapter } = makeHandler();
        const test = makeTestItem('flaky');
        const { onData, onExit } = handler.init([test], makeHandlerConfig({ repeatEach: 2 }), 'Batch 1');

        report(onData, { testId: 'flaky', repeatEachIndex: 0, ok: false });
        report(onData, { testId: 'flaky', repeatEachIndex: 1, ok: true });
        await onExit(0);

        expect(savedResult(adapter).report.status).toBe(TestStatus.Passed);
    });
});

describe('PlaywrightTestEventHandler — serial children with the same title', () => {
    const flowId = '[chrome] tests/foo.spec.ts > flow';
    const stepId = '[chrome] tests/foo.spec.ts > step';

    it('passes a serial group whose two children with the same title both passed', async () => {
        const { handler, adapter } = makeHandler();
        // A serial describe with two nested describes, each with a test called "step"
        const test = makeTestItem(flowId, { meta: { children: ['step', 'step'] } });
        const { onData, onExit } = handler.init([test], makeHandlerConfig(), 'Batch 1');

        report(onData, { testId: flowId, title: 'step', titlePath: ['flow', 'login', 'step'], ok: true });
        report(onData, { testId: flowId, title: 'step', titlePath: ['flow', 'logout', 'step'], ok: true });
        const allReported = await onExit(0);

        expect(allReported).toBe(true);
        expect(savedResult(adapter).report.status).toBe(TestStatus.Passed);
    });

    it('passes a serial group whose children have title paths that join to the same text', async () => {
        const { handler, adapter } = makeHandler();
        const test = makeTestItem(flowId, { meta: { children: ['c', 'b > c'] } });
        const { onData, onExit } = handler.init([test], makeHandlerConfig(), 'Batch 1');

        report(onData, { testId: flowId, title: 'c', titlePath: ['flow', 'a > b', 'c'], ok: true });
        report(onData, { testId: flowId, title: 'b > c', titlePath: ['flow', 'a', 'b > c'], ok: true });
        const allReported = await onExit(0);

        expect(allReported).toBe(true);
        expect(savedResult(adapter).report.status).toBe(TestStatus.Passed);
    });

    it('shows a child for each of two tests with the same title in different files', () => {
        const { handler, addTestSpy } = makeHandler();
        const first = makeTestItem('a.spec.ts > step', { meta: { file: 'a.spec.ts' } });
        const second = makeTestItem('b.spec.ts > step', { meta: { file: 'b.spec.ts' } });
        const { onData } = handler.init([first, second], makeHandlerConfig(), 'Batch 1');

        report(onData, { testId: first.testId, title: 'step', titlePath: ['step'] });
        report(onData, { testId: second.testId, title: 'step', titlePath: ['step'] });

        expect(addTestSpy.mock.calls.map(([test]) => test.testId)).toEqual([first.testId, second.testId]);
    });

    it('keeps the result of a test apart from a serial child with the same title in the same file', async () => {
        const { handler, adapter } = makeHandler();
        const group = makeTestItem(flowId, { meta: { children: ['step'] } });
        const single = makeTestItem(stepId);
        const { onData, onExit } = handler.init([group, single], makeHandlerConfig(), 'Batch 1');

        report(onData, { testId: flowId, title: 'step', titlePath: ['flow', 'step'], ok: true });
        report(onData, { testId: stepId, title: 'step', titlePath: ['step'], ok: false });
        await onExit(1);

        const statuses = Object.fromEntries(
            vi
                .mocked(adapter.recordTestResult)
                .mock.calls.map(([, saved, record]) => [saved.testId, record(EMPTY_TEST_HISTORY).report.status]),
        );
        expect(statuses).toEqual({
            [group.testId]: TestStatus.Passed,
            [single.testId]: TestStatus.Failed,
        });
    });
});
