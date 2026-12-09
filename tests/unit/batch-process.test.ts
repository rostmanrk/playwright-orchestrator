import { describe, it, expect, onTestFinished, vi } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { rm, writeFile } from 'node:fs/promises';
import { BatchProcess } from '../../packages/core/src/runner/batch-process.js';
import type { PlaywrightCli } from '../../packages/core/src/helpers/playwright-cli.js';
import type { TestEventHandlerFactory } from '../../packages/core/src/runner/test-event-handler.js';
import type { TestItem, TestRunConfig } from '../../packages/core/src/types/adapters.js';
import { Grouping } from '../../packages/core/src/types/adapters.js';
import { makeGrepPatterns } from '../../packages/core/src/helpers/regex.js';
import { toError } from '../../packages/core/src/helpers/error.js';
import { registerOnExit } from '../../packages/core/src/helpers/register-on-exit.js';
import { makeConfig, makeTestItem } from '../utils/factories.js';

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
}: { supportsTestList?: boolean; lines?: string[]; exitCode?: number; error?: Error } = {}) {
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

/** An event handler whose exit returns the error it was given, like the real one */
function makeEventHandler() {
    const onData = vi.fn();
    const onExit = vi.fn((_exitCode: number | null, error?: unknown) =>
        Promise.resolve(error === undefined ? { outcomes: [] } : { outcomes: [], error: toError(error) }),
    );
    const factory: TestEventHandlerFactory = vi.fn(() => ({ onData, onExit }));
    return { factory, onData, onExit };
}

function makeBatchProcess(playwrightCli: PlaywrightCli, eventHandlerFactory: TestEventHandlerFactory) {
    return new BatchProcess(
        {
            runId: 'run-id',
            shardId: 'shard',
            outputFolder: 'blob-reports',
            heartbeatInterval: 15_000,
            heartbeatTimeout: 60_000,
        },
        playwrightCli,
        eventHandlerFactory,
    );
}

async function runBatch(
    tests: TestItem[],
    {
        config = makeConfig(),
        playwright = makePlaywrightCli(),
        eventHandler = makeEventHandler(),
        signal = new AbortController().signal,
    }: {
        config?: TestRunConfig;
        playwright?: ReturnType<typeof makePlaywrightCli>;
        eventHandler?: ReturnType<typeof makeEventHandler>;
        signal?: AbortSignal;
    } = {},
) {
    const batchProcess = makeBatchProcess(playwright.playwrightCli, eventHandler.factory);
    const result = await batchProcess.run(tests, 3, { config, browsers: { chrome: 'ws://browser' }, signal });
    return { run: playwright.runs[0], result, ...eventHandler };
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
        const config = makeConfig({ args: ['--retries', '1'], configFile: 'tmp.config.ts' });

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
        const config = makeConfig({ configFile: 'tmp.config.ts', options: { grouping: Grouping.Test } });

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

describe('BatchProcess — results', () => {
    it("names the batch and passes Playwright's output to the event handler", async () => {
        const tests = [makeTestItem('foo')];
        const config = makeConfig();

        const { factory, onData } = await runBatch(tests, {
            config,
            playwright: makePlaywrightCli({ lines: ['{"type":"begin"}'] }),
        });

        expect(factory).toHaveBeenCalledWith(tests, config, 'Batch 3');
        expect(onData).toHaveBeenCalledWith('{"type":"begin"}', false);
    });

    it("passes Playwright's exit code to the event handler and returns its result", async () => {
        const { onExit, result } = await runBatch([makeTestItem('foo')], {
            playwright: makePlaywrightCli({ exitCode: 1 }),
        });

        expect(onExit).toHaveBeenCalledExactlyOnceWith(1);
        expect(result).toEqual({ outcomes: [] });
    });

    it('saves the tests as failed and returns the error when Playwright does not start', async () => {
        const error = new Error('spawn failed');
        const playwright = makePlaywrightCli({ error });
        const eventHandler = makeEventHandler();

        const { result } = await runBatch([makeTestItem('foo')], { playwright, eventHandler });

        expect(result.error).toBe(error);
        expect(eventHandler.onExit).toHaveBeenCalledExactlyOnceWith(null, error);
        expect(existsSync(playwright.runs[0].args[1])).toBe(false);
    });

    it('saves the tests as failed and returns the error when the test list cannot be written', async () => {
        const error = new Error('disk full');
        vi.mocked(writeFile).mockRejectedValueOnce(error);
        const playwright = makePlaywrightCli();
        const eventHandler = makeEventHandler();

        const { result } = await runBatch([makeTestItem('foo')], { playwright, eventHandler });

        expect(result.error).toBe(error);
        expect(playwright.runs).toEqual([]);
        expect(eventHandler.onExit).toHaveBeenCalledExactlyOnceWith(null, error);
    });

    it('returns the error without running Playwright when the event handler cannot be created', async () => {
        const error = new Error('unknown project');
        const playwright = makePlaywrightCli();
        const eventHandler = makeEventHandler();
        vi.mocked(eventHandler.factory).mockImplementationOnce(() => {
            throw error;
        });

        const { result } = await runBatch([makeTestItem('foo')], { playwright, eventHandler });

        expect(result).toEqual({ outcomes: [], error });
        expect(playwright.runs).toEqual([]);
    });

    it('returns the result when the test list cannot be removed, and removes the file on exit', async () => {
        vi.mocked(rm).mockRejectedValueOnce(new Error('EBUSY'));

        const { result, run } = await runBatch([makeTestItem('foo')]);

        expect(result).toEqual({ outcomes: [] });
        const testListFile = run.args[1];
        expect(existsSync(testListFile)).toBe(true);
        const removeOnExit = vi.mocked(registerOnExit).mock.lastCall![0];
        removeOnExit();
        expect(existsSync(testListFile)).toBe(false);
    });
});
