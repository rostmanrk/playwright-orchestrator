import { describe, it, expect, vi } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { BatchProcess } from '../../packages/core/src/runner/batch-process.js';
import type { PlaywrightCli } from '../../packages/core/src/helpers/run-playwright.js';
import type { TestEventHandlerFactory } from '../../packages/core/src/runner/test-event-handler.js';
import type { TestItem, TestRunConfig } from '../../packages/core/src/types/adapters.js';
import { Grouping } from '../../packages/core/src/types/adapters.js';
import { makeConfig, makeTestItem } from '../utils/factories.js';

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

function makeEventHandler({ allReported = true }: { allReported?: boolean } = {}) {
    const onData = vi.fn();
    const onExit = vi.fn().mockResolvedValue(allReported);
    const batchResolver = { success: vi.fn(), fail: vi.fn() };
    const factory: TestEventHandlerFactory = vi.fn(() => ({ onData, onExit, batchResolver }));
    return { factory, onData, onExit, batchResolver };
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
    await batchProcess.run(tests, 3, { config, browsers: { chrome: 'ws://browser' }, signal });
    return { run: playwright.runs[0], ...eventHandler };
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
        const { run } = await runBatch([makeTestItem('foo')], {
            playwright: makePlaywrightCli({ supportsTestList: false }),
        });

        expect(run.args[0]).toBe('--grep');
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

    it('marks the batch passed when every test reported', async () => {
        const { onExit, batchResolver } = await runBatch([makeTestItem('foo')], {
            playwright: makePlaywrightCli({ exitCode: 1 }),
        });

        expect(onExit).toHaveBeenCalledWith(1);
        expect(batchResolver.success).toHaveBeenCalled();
        expect(batchResolver.fail).not.toHaveBeenCalled();
    });

    it('marks the batch failed when a test did not report', async () => {
        const { batchResolver } = await runBatch([makeTestItem('foo')], {
            eventHandler: makeEventHandler({ allReported: false }),
        });

        expect(batchResolver.fail).toHaveBeenCalledWith();
    });

    it('saves the tests as failed and rethrows when Playwright does not start', async () => {
        const error = new Error('spawn failed');
        const playwright = makePlaywrightCli({ error });
        const eventHandler = makeEventHandler();

        await expect(runBatch([makeTestItem('foo')], { playwright, eventHandler })).rejects.toBe(error);

        expect(eventHandler.onExit).toHaveBeenCalledWith(null);
        expect(eventHandler.batchResolver.fail).toHaveBeenCalledWith(error);
        expect(existsSync(playwright.runs[0].args[1])).toBe(false);
    });
});
