import { afterEach, describe, it, expect, vi } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { ShardEnvironment, type Environment } from '../../packages/core/src/runner/shard-environment.js';
import { TestExecutionReporter } from '../../packages/core/src/runner/test-execution-reporter.js';
import type { BrowserManager } from '../../packages/core/src/runner/browser-manager.js';
import type { WebServerManager } from '../../packages/core/src/runner/web-server-manager.js';
import type { GlobalSetupManager } from '../../packages/core/src/runner/global-setup-manager.js';
import { loadPlaywrightConfig, type PlaywrightConfig } from '../../packages/core/src/helpers/playwright-config.js';
import type { PlaywrightCli } from '../../packages/core/src/helpers/playwright-cli.js';
import { makeConfig } from '../utils/factories.js';

vi.mock('../../packages/core/src/helpers/register-on-exit.js', () => ({ registerOnExit: vi.fn() }));
vi.mock('../../packages/core/src/helpers/playwright-config.js', () => ({ loadPlaywrightConfig: vi.fn() }));

const playwrightConfig: PlaywrightConfig = {
    config: {},
    configDir: '',
    globalSetups: [],
    globalTeardowns: [],
    webServers: [],
};

interface PlaywrightRun {
    args: string[];
    onLine?: (line: string, isError: boolean) => void;
    env?: NodeJS.ProcessEnv;
    signal?: AbortSignal;
}

type Step =
    | 'loadConfig'
    | 'runBrowsers'
    | 'startServers'
    | 'runSetup'
    | 'runTeardownProjects'
    | 'runGlobalTeardown'
    | 'stopServers'
    | 'closeBrowsers';

/**
 * An environment whose parts record each step in `steps`, fail the steps in `failing` and never finish the steps
 * in `pending`
 */
function makeEnvironment(failing: Partial<Record<Step, Error>> = {}, pending: Step[] = []) {
    const steps: string[] = [];
    const step =
        <T>(name: Step, value?: T) =>
        () => {
            steps.push(name);
            if (pending.includes(name)) return new Promise<T>(() => {});
            const error = failing[name];
            return error ? Promise.reject(error) : Promise.resolve(value as T);
        };
    vi.mocked(loadPlaywrightConfig).mockImplementation(step('loadConfig', playwrightConfig));
    const browserManager = {
        runBrowsers: vi.fn(step('runBrowsers', { chrome: 'ws://browser' })),
        closeBrowsers: vi.fn(step('closeBrowsers')),
    } as unknown as BrowserManager;
    const webServerManager = {
        startServers: vi.fn(step('startServers')),
        stopServers: vi.fn(step('stopServers')),
    } as unknown as WebServerManager;
    const globalSetupManager = {
        runSetup: vi.fn(step('runSetup')),
        runTeardownProjects: vi.fn(step('runTeardownProjects')),
        runGlobalTeardown: vi.fn(step('runGlobalTeardown')),
    } as unknown as GlobalSetupManager;
    const playwrightRuns: PlaywrightRun[] = [];
    const playwrightCli: PlaywrightCli = {
        supportsTestList: false,
        run: (args, onLine, env, signal) => {
            playwrightRuns.push({ args, onLine, env, signal });
            return Promise.resolve(0);
        },
    };
    const reporter = new TestExecutionReporter();
    const errors = vi.spyOn(reporter, 'error').mockImplementation(() => {});
    const shardEnvironment = new ShardEnvironment(
        reporter,
        browserManager,
        webServerManager,
        globalSetupManager,
        playwrightCli,
    );
    return { shardEnvironment, steps, browserManager, webServerManager, globalSetupManager, errors, playwrightRuns };
}

const tempFolders: string[] = [];

afterEach(() => {
    for (const folder of tempFolders.splice(0)) {
        rmSync(folder, { recursive: true, force: true });
    }
});

/** A config file path in a new temporary folder; the file itself does not exist */
function makeConfigFile() {
    const folder = mkdtempSync(path.join(tmpdir(), 'shard-environment-'));
    tempFolders.push(folder);
    return path.join(folder, 'playwright.config.ts');
}

/** A run config whose config file is in a new temporary folder */
function makeShardConfig() {
    return makeConfig({ configFile: makeConfigFile() });
}

describe('ShardEnvironment', () => {
    it('starts every part before the body and stops them after it, in reverse', async () => {
        const { shardEnvironment, steps } = makeEnvironment();

        await shardEnvironment.run(makeShardConfig(), () => {
            steps.push('body');
            return Promise.resolve();
        });

        expect(steps).toEqual([
            'loadConfig',
            'runBrowsers',
            'startServers',
            'runSetup',
            'body',
            'runTeardownProjects',
            'runGlobalTeardown',
            'stopServers',
            'closeBrowsers',
        ]);
    });

    it('gives the body a Playwright that runs with a temporary config next to the original, removed after', async () => {
        const { shardEnvironment, playwrightRuns } = makeEnvironment();
        const configFile = makeConfigFile();
        const config = makeConfig({ configFile });
        const onLine = vi.fn();
        const env = { ORCHESTRATOR_TEST_VARIABLE: 'kept' };
        const signal = new AbortController().signal;
        let environment: Environment | undefined;
        let tempConfigFile = '';
        let tempConfig = '';

        await shardEnvironment.run(config, async (given) => {
            environment = given;
            await given.playwright.run(['--project', 'chrome'], onLine, env, signal);
            tempConfigFile = playwrightRuns[0].args.at(-1)!;
            tempConfig = readFileSync(tempConfigFile, 'utf-8');
        });

        expect(environment!.config).toBe(config);
        expect(environment!.playwright.supportsTestList).toBe(false);
        expect(playwrightRuns).toEqual([
            { args: ['--project', 'chrome', '--config', tempConfigFile], onLine, env, signal },
        ]);
        expect(path.dirname(tempConfigFile)).toBe(path.dirname(configFile));
        expect(tempConfig).toContain(`import config from '${configFile.replace(/\\/g, '/')}';`);
        expect(existsSync(tempConfigFile)).toBe(false);
    });

    it('points projects at the browser servers in the temporary config', async () => {
        const { shardEnvironment, playwrightRuns } = makeEnvironment();
        let tempConfig = '';

        await shardEnvironment.run(makeShardConfig(), async ({ playwright }) => {
            await playwright.run([]);
            tempConfig = readFileSync(playwrightRuns[0].args.at(-1)!, 'utf-8');
        });

        expect(tempConfig).toContain('const browsers: Record<string, string> = {"chrome":"ws://browser"};');
    });

    it('passes the loaded Playwright config to the web servers and global setup and teardown', async () => {
        const { shardEnvironment, webServerManager, globalSetupManager } = makeEnvironment();
        let environment: Environment | undefined;

        await shardEnvironment.run(makeShardConfig(), (given) => {
            environment = given;
            return Promise.resolve();
        });

        expect(webServerManager.startServers).toHaveBeenCalledWith(playwrightConfig);
        expect(globalSetupManager.runSetup).toHaveBeenCalledWith(environment, playwrightConfig);
        expect(globalSetupManager.runTeardownProjects).toHaveBeenCalledWith(environment);
        expect(globalSetupManager.runGlobalTeardown).toHaveBeenCalledWith(playwrightConfig);
    });

    it('starts nothing when the run has no config file', async () => {
        const { shardEnvironment, steps } = makeEnvironment();

        await expect(shardEnvironment.run(makeConfig(), () => Promise.resolve())).rejects.toThrow(
            'No config file provided',
        );

        expect(steps).toEqual([]);
    });

    it('tears everything down and rethrows when the body fails', async () => {
        const { shardEnvironment, steps } = makeEnvironment();
        const error = new Error('batch loop failed');

        await expect(shardEnvironment.run(makeShardConfig(), () => Promise.reject(error))).rejects.toBe(error);

        expect(steps.slice(-4)).toEqual(['runTeardownProjects', 'runGlobalTeardown', 'stopServers', 'closeBrowsers']);
    });

    it('runs global teardown when global setup fails, without running the body', async () => {
        const error = new Error('setup project failed');
        const { shardEnvironment, steps } = makeEnvironment({ runSetup: error });
        const body = vi.fn(() => Promise.resolve());

        await expect(shardEnvironment.run(makeShardConfig(), body)).rejects.toBe(error);

        expect(body).not.toHaveBeenCalled();
        expect(steps.slice(-4)).toEqual(['runTeardownProjects', 'runGlobalTeardown', 'stopServers', 'closeBrowsers']);
    });

    it('stops the web servers when a browser fails to launch, and runs no global setup', async () => {
        const error = new Error('browser failed');
        const { shardEnvironment, steps } = makeEnvironment({ runBrowsers: error });

        await expect(shardEnvironment.run(makeShardConfig(), () => Promise.resolve())).rejects.toBe(error);

        expect(steps).toEqual(['loadConfig', 'runBrowsers', 'startServers', 'stopServers', 'closeBrowsers']);
    });

    it('stops nothing when the Playwright config cannot be loaded', async () => {
        const error = new Error('bad config');
        const { shardEnvironment, steps } = makeEnvironment({ loadConfig: error });

        await expect(shardEnvironment.run(makeShardConfig(), () => Promise.resolve())).rejects.toBe(error);

        expect(steps).toEqual(['loadConfig']);
    });

    it('runs every teardown step, throws the first teardown error and reports the others', async () => {
        const teardownError = new Error('teardown project failed');
        const { shardEnvironment, steps, errors } = makeEnvironment({
            runTeardownProjects: teardownError,
            stopServers: new Error('server would not stop'),
        });

        await expect(shardEnvironment.run(makeShardConfig(), () => Promise.resolve())).rejects.toBe(teardownError);

        expect(steps.slice(-4)).toEqual(['runTeardownProjects', 'runGlobalTeardown', 'stopServers', 'closeBrowsers']);
        expect(errors).toHaveBeenCalledExactlyOnceWith('Teardown failed: server would not stop');
    });

    it('throws the body error and reports teardown errors when both fail', async () => {
        const error = new Error('batch loop failed');
        const { shardEnvironment, errors } = makeEnvironment({ closeBrowsers: new Error('browser would not close') });

        await expect(shardEnvironment.run(makeShardConfig(), () => Promise.reject(error))).rejects.toBe(error);

        expect(errors).toHaveBeenCalledExactlyOnceWith('Teardown failed: browser would not close');
    });

    it('reports a browser that fails to launch without waiting for the web servers to start', async () => {
        const error = new Error('browser failed');
        const { shardEnvironment, steps } = makeEnvironment({ runBrowsers: error }, ['startServers']);

        await expect(shardEnvironment.run(makeShardConfig(), () => Promise.resolve())).rejects.toBe(error);

        expect(steps).toEqual(['loadConfig', 'runBrowsers', 'startServers', 'stopServers', 'closeBrowsers']);
    });

    it('waits for the browsers to launch before tearing down when a web server fails', async () => {
        const error = new Error('server failed');
        let launched = false;
        const { shardEnvironment, steps, browserManager } = makeEnvironment({ startServers: error });
        vi.mocked(browserManager.runBrowsers).mockImplementation(async () => {
            steps.push('runBrowsers');
            await new Promise((resolve) => setTimeout(resolve, 10));
            launched = true;
            return { chrome: 'ws://browser' };
        });
        vi.mocked(browserManager.closeBrowsers).mockImplementation(() => {
            steps.push(launched ? 'closeBrowsers' : 'closeBrowsers before launch');
            return Promise.resolve();
        });

        await expect(shardEnvironment.run(makeShardConfig(), () => Promise.resolve())).rejects.toBe(error);

        expect(steps.at(-1)).toBe('closeBrowsers');
    });

    it('runs global teardown when a teardown project fails', async () => {
        const error = new Error('teardown project failed');
        const { shardEnvironment, steps } = makeEnvironment({ runTeardownProjects: error });

        await expect(shardEnvironment.run(makeShardConfig(), () => Promise.resolve())).rejects.toBe(error);

        expect(steps).toContain('runGlobalTeardown');
    });
});
