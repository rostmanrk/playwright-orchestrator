import { afterEach, describe, it, expect, vi } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { ShardEnvironment, type Environment } from '../../packages/core/src/runner/shard-environment.js';
import type { EnvironmentPart } from '../../packages/core/src/runner/environment-part.js';
import { TestExecutionReporter } from '../../packages/core/src/runner/test-execution-reporter.js';
import type { BrowserManager } from '../../packages/core/src/runner/browser-manager.js';
import type { WebServerManager } from '../../packages/core/src/runner/web-server-manager.js';
import type { GlobalSetupManager } from '../../packages/core/src/runner/global-setup-manager.js';
import type { SetupProjectManager } from '../../packages/core/src/runner/setup-project-manager.js';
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
    | 'startBrowsers'
    | 'startWebServers'
    | 'startGlobalSetup'
    | 'startSetupProjects'
    | 'stopSetupProjects'
    | 'stopGlobalSetup'
    | 'stopWebServers'
    | 'stopBrowsers';

/**
 * An environment whose parts record each step in `steps`, fail the steps in `failing` and never finish starting
 * the parts in `pending`
 */
function makeEnvironment(failing: Partial<Record<Step, Error>> = {}, pending: Step[] = []) {
    const steps: string[] = [];
    const stopOf = (name: Step) => () => {
        steps.push(name);
        const error = failing[name];
        return error ? Promise.reject(error) : Promise.resolve();
    };
    const part = <T>(startName: Step, stopName: Step, value?: T) =>
        vi.fn((..._args: unknown[]): EnvironmentPart<T> => {
            steps.push(startName);
            const error = failing[startName];
            const ready = pending.includes(startName)
                ? new Promise<T>(() => {})
                : error
                  ? Promise.reject(error)
                  : Promise.resolve(value as T);
            return { ready, stop: stopOf(stopName) };
        });
    vi.mocked(loadPlaywrightConfig).mockImplementation(() => {
        steps.push('loadConfig');
        const error = failing.loadConfig;
        return error ? Promise.reject(error) : Promise.resolve(playwrightConfig);
    });
    const browserManager = {
        start: part('startBrowsers', 'stopBrowsers', { chrome: 'ws://browser' }),
    } as unknown as BrowserManager;
    const webServerManager = { start: part('startWebServers', 'stopWebServers') } as unknown as WebServerManager;
    const globalSetupManager = { start: part('startGlobalSetup', 'stopGlobalSetup') } as unknown as GlobalSetupManager;
    const setupProjectManager = {
        start: part('startSetupProjects', 'stopSetupProjects'),
    } as unknown as SetupProjectManager;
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
        setupProjectManager,
        playwrightCli,
    );
    return {
        shardEnvironment,
        steps,
        browserManager,
        webServerManager,
        globalSetupManager,
        setupProjectManager,
        errors,
        playwrightRuns,
    };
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
            'startBrowsers',
            'startWebServers',
            'startGlobalSetup',
            'startSetupProjects',
            'body',
            'stopSetupProjects',
            'stopGlobalSetup',
            'stopWebServers',
            'stopBrowsers',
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

    it('passes the projects to the browsers, the Playwright config to the other parts and the environment to the setup projects', async () => {
        const { shardEnvironment, browserManager, webServerManager, globalSetupManager, setupProjectManager } =
            makeEnvironment();
        const config = makeShardConfig();
        let environment: Environment | undefined;

        await shardEnvironment.run(config, (given) => {
            environment = given;
            return Promise.resolve();
        });

        expect(browserManager.start).toHaveBeenCalledWith(config.projects);
        expect(webServerManager.start).toHaveBeenCalledWith(playwrightConfig);
        expect(globalSetupManager.start).toHaveBeenCalledWith(playwrightConfig);
        expect(setupProjectManager.start).toHaveBeenCalledWith(environment);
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

        expect(steps.slice(-4)).toEqual(['stopSetupProjects', 'stopGlobalSetup', 'stopWebServers', 'stopBrowsers']);
    });

    it('stops what started and never starts the setup projects when global setup fails', async () => {
        const error = new Error('global setup failed');
        const { shardEnvironment, steps } = makeEnvironment({ startGlobalSetup: error });
        const body = vi.fn(() => Promise.resolve());

        await expect(shardEnvironment.run(makeShardConfig(), body)).rejects.toBe(error);

        expect(body).not.toHaveBeenCalled();
        expect(steps.slice(-4)).toEqual(['startGlobalSetup', 'stopGlobalSetup', 'stopWebServers', 'stopBrowsers']);
        expect(steps).not.toContain('startSetupProjects');
    });

    it('stops the setup projects first when a setup project fails, without running the body', async () => {
        const error = new Error('setup project failed');
        const { shardEnvironment, steps } = makeEnvironment({ startSetupProjects: error });
        const body = vi.fn(() => Promise.resolve());

        await expect(shardEnvironment.run(makeShardConfig(), body)).rejects.toBe(error);

        expect(body).not.toHaveBeenCalled();
        expect(steps.slice(-5)).toEqual([
            'startSetupProjects',
            'stopSetupProjects',
            'stopGlobalSetup',
            'stopWebServers',
            'stopBrowsers',
        ]);
    });

    it('stops the web servers when a browser fails to launch, and runs no global setup', async () => {
        const error = new Error('browser failed');
        const { shardEnvironment, steps } = makeEnvironment({ startBrowsers: error });

        await expect(shardEnvironment.run(makeShardConfig(), () => Promise.resolve())).rejects.toBe(error);

        expect(steps).toEqual(['loadConfig', 'startBrowsers', 'startWebServers', 'stopWebServers', 'stopBrowsers']);
    });

    it('reports a browser that fails to launch without waiting for the web servers to start', async () => {
        const error = new Error('browser failed');
        const { shardEnvironment, steps } = makeEnvironment({ startBrowsers: error }, ['startWebServers']);

        await expect(shardEnvironment.run(makeShardConfig(), () => Promise.resolve())).rejects.toBe(error);

        expect(steps).toEqual(['loadConfig', 'startBrowsers', 'startWebServers', 'stopWebServers', 'stopBrowsers']);
    });

    it('stops the browsers that are still launching when a web server fails', async () => {
        const error = new Error('server failed');
        const { shardEnvironment, steps } = makeEnvironment({ startWebServers: error }, ['startBrowsers']);

        await expect(shardEnvironment.run(makeShardConfig(), () => Promise.resolve())).rejects.toBe(error);

        expect(steps).toEqual(['loadConfig', 'startBrowsers', 'startWebServers', 'stopWebServers', 'stopBrowsers']);
    });

    it('stops nothing when the Playwright config cannot be loaded', async () => {
        const error = new Error('bad config');
        const { shardEnvironment, steps } = makeEnvironment({ loadConfig: error });

        await expect(shardEnvironment.run(makeShardConfig(), () => Promise.resolve())).rejects.toBe(error);

        expect(steps).toEqual(['loadConfig']);
    });

    it('runs every stop, throws the first stop error and reports the others', async () => {
        const stopError = new Error('teardown project failed');
        const { shardEnvironment, steps, errors } = makeEnvironment({
            stopSetupProjects: stopError,
            stopWebServers: new Error('server would not stop'),
        });

        await expect(shardEnvironment.run(makeShardConfig(), () => Promise.resolve())).rejects.toBe(stopError);

        expect(steps.slice(-4)).toEqual(['stopSetupProjects', 'stopGlobalSetup', 'stopWebServers', 'stopBrowsers']);
        expect(errors).toHaveBeenCalledExactlyOnceWith('Teardown failed: server would not stop');
    });

    it('throws the body error and reports stop errors when both fail', async () => {
        const error = new Error('batch loop failed');
        const { shardEnvironment, errors } = makeEnvironment({ stopBrowsers: new Error('browser would not close') });

        await expect(shardEnvironment.run(makeShardConfig(), () => Promise.reject(error))).rejects.toBe(error);

        expect(errors).toHaveBeenCalledExactlyOnceWith('Teardown failed: browser would not close');
    });
});
