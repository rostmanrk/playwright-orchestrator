import { describe, it, expect, onTestFinished, vi } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { rm, writeFile } from 'node:fs/promises';
import { BatchProcess } from '../../packages/core/src/runner/batch-process.js';
import { BatchOutcome } from '../../packages/core/src/runner/batch-outcome.js';
import { TestExecutionReporter } from '../../packages/core/src/runner/test-execution-reporter.js';
import type { PlaywrightCli } from '../../packages/core/src/helpers/playwright-cli.js';
import type { Adapter } from '../../packages/core/src/adapters/adapter.js';
import { EMPTY_TEST_HISTORY } from '../../packages/core/src/adapters/result-recording.js';
import type { TestItem, TestRunConfig } from '../../packages/core/src/types/adapters.js';
import { Grouping } from '../../packages/core/src/types/adapters.js';
import { TestStatus } from '../../packages/core/src/types/test-info.js';
import { makeGrepPatterns } from '../../packages/core/src/helpers/regex.js';
import { registerOnExit } from '../../packages/core/src/helpers/register-on-exit.js';
import { deferred } from '../utils/deferred.js';
import {
    type ConfigOverrides,
    type EventOptions,
    makeConfig,
    makeEvent,
    makeProject,
    makeTestItem,
} from '../utils/factories.js';

vi.mock('node:fs/promises', async (importOriginal) => {
    const fsPromises = await importOriginal<typeof import('node:fs/promises')>();
    return { ...fsPromises, writeFile: vi.fn(fsPromises.writeFile), rm: vi.fn(fsPromises.rm) };
});

vi.mock('../../packages/core/src/helpers/register-on-exit.js', () => ({ registerOnExit: vi.fn() }));

interface PlaywrightRun {
    args: string[];
    env: NodeJS.ProcessEnv;
    signal?: AbortSignal;
    /** The test-list file's content while Playwright runs */
    testList?: string;
}

/** A Playwright that prints `lines`, then exits with `exitCode` or fails to start with `error` */
function makePlaywrightCli({
    supportsTestList = true,
    lines = [],
    exitCode = 0,
    error,
}: { supportsTestList?: boolean; lines?: string[]; exitCode?: number | null; error?: Error } = {}) {
    const runs: PlaywrightRun[] = [];
    const playwrightCli: PlaywrightCli = {
        supportsTestList,
        run: (args, onLine, env, signal) => {
            const testListIndex = args.indexOf('--test-list');
            runs.push({
                args,
                env: env!,
                signal,
                testList: testListIndex >= 0 ? readFileSync(args[testListIndex + 1], 'utf-8') : undefined,
            });
            if (error) return Promise.reject(error);
            for (const line of lines) onLine?.(line, false);
            return Promise.resolve(exitCode);
        },
    };
    return { playwrightCli, runs };
}

/** The lines the test result reporter prints for one result of a Playwright test */
function reported(options: Omit<EventOptions, 'type'>): string[] {
    return [
        JSON.stringify(makeEvent({ ...options, type: 'begin' })),
        JSON.stringify(makeEvent({ ...options, type: 'end' })),
    ];
}

/** A config with the `chrome` and `firefox` projects, each repeated `repeatEach` times */
function makeBatchConfig({ repeatEach = 1, ...overrides }: ConfigOverrides & { repeatEach?: number } = {}) {
    return makeConfig({
        projects: ['chrome', 'firefox'].map((name) => makeProject(name, { repeatEach })),
        ...overrides,
    });
}

function makeBatchProcess(playwrightCli: PlaywrightCli) {
    const adapter = { recordTestResult: vi.fn().mockResolvedValue(undefined) } as unknown as Adapter;
    const reporter = new TestExecutionReporter();
    const rows = {
        batchStarted: vi.spyOn(reporter, 'batchStarted').mockImplementation(() => {}),
        entryStarted: vi.spyOn(reporter, 'entryStarted').mockImplementation(() => {}),
        childStarted: vi.spyOn(reporter, 'childStarted').mockImplementation(() => {}),
        childSettled: vi.spyOn(reporter, 'childSettled').mockImplementation(() => {}),
        entryFinished: vi.spyOn(reporter, 'entryFinished').mockImplementation(() => {}),
        batchFinished: vi.spyOn(reporter, 'batchFinished').mockImplementation(() => {}),
    };
    const errors = vi.spyOn(reporter, 'error').mockImplementation(() => {});
    const batchProcess = new BatchProcess(
        {
            runId: 'run-id',
            shardId: 'shard',
            outputFolder: 'blob-reports',
            heartbeatInterval: 15_000,
            heartbeatTimeout: 60_000,
        },
        playwrightCli,
        adapter,
        reporter,
    );
    return { batchProcess, adapter, rows, errors };
}

interface BatchOptions {
    config?: TestRunConfig;
    playwright?: ReturnType<typeof makePlaywrightCli>;
    signal?: AbortSignal;
    /** Runs before the batch, e.g. to fake the adapter */
    setup?: (batch: ReturnType<typeof makeBatchProcess>) => void;
}

/** Starts batch 3 without waiting for it */
function startBatch(
    tests: TestItem[],
    {
        config = makeBatchConfig(),
        playwright = makePlaywrightCli(),
        signal = new AbortController().signal,
        setup,
    }: BatchOptions = {},
) {
    const batch = makeBatchProcess(playwright.playwrightCli);
    setup?.(batch);
    const result = batch.batchProcess.run(tests, 3, { config, browsers: { chrome: 'ws://browser' }, signal });
    return { result, runs: playwright.runs, ...batch };
}

async function runBatch(tests: TestItem[], options: BatchOptions = {}) {
    const { result, runs, ...batch } = startBatch(tests, options);
    return { result: await result, run: runs[0], runs, ...batch };
}

/** The test and report row of the first result saved, recorded on a test with no history */
function savedResult(adapter: Adapter) {
    const [[, test, record]] = vi.mocked(adapter.recordTestResult).mock.calls;
    return { test, report: record(EMPTY_TEST_HISTORY).report };
}

describe('BatchProcess — test selection', () => {
    it('selects the tests with a test list when Playwright supports it', async () => {
        const tests = [makeTestItem('foo', { meta: { titlePath: ['group', 'foo'] } })];

        const { run } = await runBatch(tests);

        expect(run.args.slice(0, 2)).toEqual(['--test-list', expect.stringContaining('.test-list.txt')]);
        expect(run.testList).toBe('[chrome] › tests/foo.spec.ts › group › foo');
        expect(existsSync(run.args[1])).toBe(false);
    });

    it('selects the tests with --grep when Playwright has no --test-list', async () => {
        const tests = [makeTestItem('foo'), makeTestItem('bar', { meta: { projects: ['firefox'] } })];

        const { run } = await runBatch(tests, { playwright: makePlaywrightCli({ supportsTestList: false }) });

        expect(run.args.slice(0, 2)).toEqual([
            '--grep',
            [...makeGrepPatterns(tests[0].meta), ...makeGrepPatterns(tests[1].meta)].join('|'),
        ]);
    });

    it('selects the tests with --grep when a title contains ›', async () => {
        const { run } = await runBatch([makeTestItem('foo', { meta: { titlePath: ['a › b'] } })]);

        expect(run.args[0]).toBe('--grep');
    });
});

describe('BatchProcess — Playwright invocation', () => {
    it('passes the user arguments, one worker, the reporters, each project once and the config', async () => {
        const tests = [
            makeTestItem('foo', { meta: { projects: ['chrome', 'firefox'] } }),
            makeTestItem('bar', { meta: { projects: ['chrome'] } }),
        ];
        const config = makeBatchConfig({ args: ['--retries', '1'], configFile: 'tmp.config.ts' });

        const { run } = await runBatch(tests, { config });

        expect(run.args.slice(2)).toEqual([
            '--retries',
            '1',
            '--workers',
            '1',
            '--reporter',
            'blob,@playwright-orchestrator/core/test-result-reporter',
            '--project',
            'chrome',
            '--project',
            'firefox',
            '--config',
            'tmp.config.ts',
        ]);
    });

    it('names the blob file, passes the browsers with a config file, and the grouping', async () => {
        const config = makeBatchConfig({ configFile: 'tmp.config.ts', options: { grouping: Grouping.Test } });

        const { run } = await runBatch([makeTestItem('foo')], { config });

        expect(run.env.PLAYWRIGHT_BLOB_OUTPUT_FILE).toMatch(/^blob-reports[\\/][0-9a-f-]{36}\.zip$/);
        expect(run.env.PLAYWRIGHT_ORCHESTRATOR_BROWSERS).toBe('{"chrome":"ws://browser"}');
        expect(run.env.PLAYWRIGHT_ORCHESTRATOR_GROUPING).toBe(Grouping.Test);
    });

    it("passes the shard's own environment through", async () => {
        vi.stubEnv('ORCHESTRATOR_TEST_VARIABLE', 'kept');
        onTestFinished(() => {
            vi.unstubAllEnvs();
        });

        const { run } = await runBatch([makeTestItem('foo')]);

        expect(run.env.ORCHESTRATOR_TEST_VARIABLE).toBe('kept');
    });

    it('passes no browsers without a config file', async () => {
        const { run } = await runBatch([makeTestItem('foo')]);

        expect(run.env).not.toHaveProperty('PLAYWRIGHT_ORCHESTRATOR_BROWSERS');
    });

    it('passes the interrupt signal to Playwright', async () => {
        const signal = new AbortController().signal;

        const { run } = await runBatch([makeTestItem('foo')], { signal });

        expect(run.signal).toBe(signal);
    });
});

describe('BatchProcess — progress', () => {
    it('shows the batch, named by its number, and each of its entries', async () => {
        const tests = [makeTestItem('foo'), makeTestItem('bar')];

        const { rows } = await runBatch(tests);

        expect(rows.batchStarted).toHaveBeenCalledExactlyOnceWith('Batch 3');
        expect(rows.entryStarted.mock.calls).toEqual([
            ['Batch 3', tests[0]],
            ['Batch 3', tests[1]],
        ]);
    });

    it('shows a child for each repeat run, numbering the repeats', async () => {
        const lines = [
            ...reported({ testId: 'foo', repeatEachIndex: 0 }),
            ...reported({ testId: 'foo', repeatEachIndex: 1 }),
        ];

        const { rows } = await runBatch([makeTestItem('foo')], {
            config: makeBatchConfig({ repeatEach: 2 }),
            playwright: makePlaywrightCli({ lines }),
        });

        const displayNames = rows.childStarted.mock.calls.map(([_test, _childId, displayName]) => displayName);
        expect(displayNames).toEqual([expect.stringContaining('(1/2)'), expect.stringContaining('(2/2)')]);
    });

    it('starts a retry as the same child, naming the retry', async () => {
        const lines = [
            ...reported({ testId: 'foo', retries: 1, ok: false }),
            ...reported({ testId: 'foo', retry: 1, retries: 1 }),
        ];

        const { rows } = await runBatch([makeTestItem('foo')], { playwright: makePlaywrightCli({ lines }) });

        const [[, firstChildId], [, retryChildId, retryName]] = rows.childStarted.mock.calls;
        expect(retryChildId).toBe(firstChildId);
        expect(retryName).toContain('(retry: 1)');
        expect(rows.childSettled).toHaveBeenCalledExactlyOnceWith(expect.anything(), firstChildId, true);
    });

    it('settles a child on its last attempt', async () => {
        const { rows } = await runBatch([makeTestItem('foo')], {
            playwright: makePlaywrightCli({ lines: reported({ testId: 'foo', ok: false }) }),
        });

        const [[, childId]] = rows.childStarted.mock.calls;
        expect(rows.childSettled).toHaveBeenCalledExactlyOnceWith(
            expect.objectContaining({ testId: 'foo' }),
            childId,
            false,
        );
    });

    it('reports a line it cannot parse and an event of a test outside the batch', async () => {
        const lines = [
            'not json',
            JSON.stringify(makeEvent({ testId: 'other', type: 'begin' })),
            ...reported({ testId: 'foo' }),
        ];

        const { errors } = await runBatch([makeTestItem('foo')], { playwright: makePlaywrightCli({ lines }) });

        expect(errors).toHaveBeenCalledWith('Failed to parse test report event');
        expect(errors).toHaveBeenCalledWith(expect.stringContaining('other'));
    });

    it('reports a line that is not an event and goes on with the batch', async () => {
        const lines = ['null', '{"type":"begin"}', ...reported({ testId: 'foo' })];

        const { result, errors } = await runBatch([makeTestItem('foo')], { playwright: makePlaywrightCli({ lines }) });

        expect(errors).toHaveBeenCalledTimes(2);
        expect(errors).toHaveBeenCalledWith(expect.stringContaining('Failed to handle test report event'));
        expect(result).toEqual({ outcomes: [expect.objectContaining({ status: TestStatus.Passed })] });
    });
});

describe('BatchProcess — results', () => {
    it('saves each test once with its outcome, finishes its entry and returns the outcomes', async () => {
        const passed = makeTestItem('passed');
        const failed = makeTestItem('failed');
        const lines = [...reported({ testId: 'passed' }), ...reported({ testId: 'failed', ok: false })];

        const { result, adapter, rows } = await runBatch([passed, failed], {
            playwright: makePlaywrightCli({ lines, exitCode: 1 }),
        });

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
        expect(rows.batchFinished).toHaveBeenCalledExactlyOnceWith('Batch 3', true);
    });

    it('saves a test that did not report every run as failed, logging the exit code', async () => {
        const test = makeTestItem('partial');
        // Repeat 0 is still running and repeat 1 never starts when Playwright exits
        const lines = [JSON.stringify(makeEvent({ testId: 'partial', type: 'begin' }))];

        const { result, adapter, rows, errors } = await runBatch([test], {
            config: makeBatchConfig({ repeatEach: 2 }),
            playwright: makePlaywrightCli({ lines, exitCode: 137 }),
        });

        expect(savedResult(adapter)).toEqual({ test, report: expect.objectContaining({ status: TestStatus.Failed }) });
        expect(result).toEqual({ outcomes: [expect.objectContaining({ unreported: true })] });
        expect(errors).toHaveBeenCalledWith(expect.stringMatching(/partial.*code 137/));
        const [[, childId]] = rows.childStarted.mock.calls;
        expect(rows.childSettled).toHaveBeenCalledExactlyOnceWith(test, childId, false);
        expect(rows.entryFinished).toHaveBeenCalledExactlyOnceWith(test, false);
        expect(rows.batchFinished).toHaveBeenCalledExactlyOnceWith('Batch 3', false);
    });

    it('waits for every save, returns only the saved outcomes and the save error', async () => {
        const saveError = new Error('storage down');
        const lost = makeTestItem('lost');
        const saved = makeTestItem('saved');
        const slowSave = deferred();
        const lines = [...reported({ testId: 'lost' }), ...reported({ testId: 'saved' })];

        const { result, rows } = startBatch([lost, saved], {
            playwright: makePlaywrightCli({ lines }),
            setup: ({ adapter }) => {
                vi.mocked(adapter.recordTestResult).mockImplementation((_runId, test) =>
                    test.testId === 'lost' ? Promise.reject(saveError) : slowSave.promise,
                );
            },
        });
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(rows.batchFinished).not.toHaveBeenCalled();
        slowSave.resolve();

        expect(await result).toEqual({ outcomes: [expect.objectContaining({ test: saved })], error: saveError });
        expect(rows.entryFinished).toHaveBeenCalledExactlyOnceWith(saved, true);
        expect(rows.batchFinished).toHaveBeenCalledExactlyOnceWith('Batch 3', false);
    });

    it('fails the batch and returns the error when the outcome cannot be decided', async () => {
        const finishError = new Error('broken outcome');
        vi.spyOn(BatchOutcome.prototype, 'finish').mockImplementationOnce(() => {
            throw finishError;
        });

        const { result, adapter, rows } = await runBatch([makeTestItem('foo')]);

        expect(result).toEqual({ outcomes: [], error: finishError });
        expect(adapter.recordTestResult).not.toHaveBeenCalled();
        expect(rows.batchFinished).toHaveBeenCalledExactlyOnceWith('Batch 3', false);
    });

    it('returns the error without running Playwright when a test names a project the run does not have', async () => {
        const { result, runs, adapter, rows } = await runBatch([
            makeTestItem('foo', { meta: { projects: ['webkit'] } }),
        ]);

        expect(result).toEqual({
            outcomes: [],
            error: expect.objectContaining({ message: expect.stringContaining('webkit') }),
        });
        expect(runs).toEqual([]);
        expect(adapter.recordTestResult).not.toHaveBeenCalled();
        expect(rows.batchStarted).not.toHaveBeenCalled();
    });

    it('returns the error without running Playwright when the batch cannot be shown', async () => {
        const error = new Error('cannot render');

        const { result, runs, adapter } = await runBatch([makeTestItem('foo')], {
            setup: ({ rows }) => {
                rows.entryStarted.mockImplementation(() => {
                    throw error;
                });
            },
        });

        expect(result).toEqual({ outcomes: [], error });
        expect(runs).toEqual([]);
        expect(adapter.recordTestResult).not.toHaveBeenCalled();
    });

    it('saves a test that did not report as failed, logging that the shard was interrupted', async () => {
        const interruption = new AbortController();
        interruption.abort();

        const { result, errors } = await runBatch([makeTestItem('foo')], {
            signal: interruption.signal,
            playwright: makePlaywrightCli({ exitCode: null }),
        });

        expect(result).toEqual({
            outcomes: [expect.objectContaining({ status: TestStatus.Failed, unreported: true })],
        });
        expect(errors).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/foo.*shard was interrupted/));
    });
});

describe('BatchProcess — failures to start', () => {
    it('saves the tests as failed and returns the error when Playwright does not start, logging it', async () => {
        const error = new Error('spawn failed');

        const { result, run, adapter, rows, errors } = await runBatch([makeTestItem('foo')], {
            playwright: makePlaywrightCli({ error }),
        });

        expect(savedResult(adapter).report).toEqual(expect.objectContaining({ status: TestStatus.Failed }));
        expect(result).toEqual({ outcomes: [expect.objectContaining({ status: TestStatus.Failed })], error });
        expect(errors).toHaveBeenCalledWith(expect.stringMatching(/foo did not run.*spawn failed/));
        expect(rows.batchFinished).toHaveBeenCalledExactlyOnceWith('Batch 3', false);
        expect(existsSync(run.args[1])).toBe(false);
    });

    it('saves the tests as failed and returns the error when the test list cannot be written', async () => {
        const error = new Error('disk full');
        vi.mocked(writeFile).mockRejectedValueOnce(error);

        const { result, runs, adapter } = await runBatch([makeTestItem('foo')]);

        expect(runs).toEqual([]);
        expect(savedResult(adapter).report).toEqual(expect.objectContaining({ status: TestStatus.Failed }));
        expect(result.error).toBe(error);
    });

    it('returns a value Playwright rejects with that is not an Error as an Error', async () => {
        const playwrightCli: PlaywrightCli = {
            supportsTestList: true,
            // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors -- a spawn can reject with any value
            run: () => Promise.reject('spawn failed'),
        };

        const { result } = await runBatch([makeTestItem('foo')], { playwright: { playwrightCli, runs: [] } });

        expect(result.error).toEqual(new Error('spawn failed'));
    });

    it('returns the save error when Playwright does not start and a result cannot be saved', async () => {
        const saveError = new Error('storage down');

        const { result, rows } = await runBatch([makeTestItem('foo')], {
            playwright: makePlaywrightCli({ error: new Error('spawn failed') }),
            setup: ({ adapter }) => {
                vi.mocked(adapter.recordTestResult).mockRejectedValue(saveError);
            },
        });

        expect(result.error).toBe(saveError);
        expect(rows.batchFinished).toHaveBeenCalledExactlyOnceWith('Batch 3', false);
    });

    it('returns the result when the test list cannot be removed, and removes the file on exit', async () => {
        vi.mocked(rm).mockRejectedValueOnce(new Error('EBUSY'));

        const { result, run } = await runBatch([makeTestItem('foo')], {
            playwright: makePlaywrightCli({ lines: reported({ testId: 'foo' }) }),
        });

        expect(result).toEqual({ outcomes: [expect.objectContaining({ status: TestStatus.Passed })] });
        const testListFile = run.args[1];
        expect(existsSync(testListFile)).toBe(true);
        const removeOnExit = vi.mocked(registerOnExit).mock.lastCall![0];
        removeOnExit();
        expect(existsSync(testListFile)).toBe(false);
    });
});
