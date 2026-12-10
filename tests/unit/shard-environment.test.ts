import { afterEach, describe, it, expect, vi } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { ShardEnvironment, type Environment } from '../../packages/core/src/runner/shard-environment.js';
import { TestExecutionReporter } from '../../packages/core/src/runner/test-execution-reporter.js';
import type { BrowserManager } from '../../packages/core/src/runner/browser-manager.js';
import type { WebServerManager } from '../../packages/core/src/runner/web-server-manager.js';
import type { GlobalSetupManager } from '../../packages/core/src/runner/global-setup-manager.js';
import type { PlaywrightConfigLoader } from '../../packages/core/src/helpers/playwright-config.js';
import { makeConfig } from '../utils/factories.js';

vi.mock('../../packages/core/src/helpers/register-on-exit.js', () => ({ registerOnExit: vi.fn() }));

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
    const configLoader = { loadPlaywrightConfig: vi.fn(step('loadConfig')) } as unknown as PlaywrightConfigLoader;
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
    const reporter = new TestExecutionReporter();
    const errors = vi.spyOn(reporter, 'error').mockImplementation(() => {});
    const shardEnvironment = new ShardEnvironment(
        reporter,
        configLoader,
        browserManager,
        webServerManager,
        globalSetupManager,
    );
    return { shardEnvironment, steps, browserManager, globalSetupManager, errors };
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

describe('ShardEnvironment', () => {
    it('starts every part before the body and stops them after it, in reverse', async () => {
        const { shardEnvironment, steps } = makeEnvironment();

        await shardEnvironment.run(makeConfig(), () => {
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

    it('gives the body a temporary config next to the original and the browsers, and removes the config after', async () => {
        const { shardEnvironment, globalSetupManager } = makeEnvironment();
        const configFile = makeConfigFile();
        const config = makeConfig({ configFile });
        let environment: Environment | undefined;
        let tempConfig = '';

        await shardEnvironment.run(config, (given) => {
            environment = given;
            tempConfig = readFileSync(given.config.configFile!, 'utf-8');
            return Promise.resolve();
        });

        expect(environment!.browsers).toEqual({ chrome: 'ws://browser' });
        expect(path.dirname(environment!.config.configFile!)).toBe(path.dirname(configFile));
        expect(tempConfig).toContain(`import config from '${configFile.replace(/\\/g, '/')}';`);
        expect(existsSync(environment!.config.configFile!)).toBe(false);
        expect(config.configFile).toBe(configFile);
        expect(globalSetupManager.runSetup).toHaveBeenCalledWith(environment!.config, environment!.browsers);
    });

    it('writes no config when the run has no config file', async () => {
        const { shardEnvironment } = makeEnvironment();
        let environment: Environment | undefined;

        await shardEnvironment.run(makeConfig(), (given) => {
            environment = given;
            return Promise.resolve();
        });

        expect(environment!.config.configFile).toBeUndefined();
    });

    it('tears everything down and rethrows when the body fails', async () => {
        const { shardEnvironment, steps } = makeEnvironment();
        const error = new Error('batch loop failed');

        await expect(shardEnvironment.run(makeConfig(), () => Promise.reject(error))).rejects.toBe(error);

        expect(steps.slice(-4)).toEqual(['runTeardownProjects', 'runGlobalTeardown', 'stopServers', 'closeBrowsers']);
    });

    it('runs global teardown when global setup fails, without running the body', async () => {
        const error = new Error('setup project failed');
        const { shardEnvironment, steps } = makeEnvironment({ runSetup: error });
        const body = vi.fn(() => Promise.resolve());

        await expect(shardEnvironment.run(makeConfig(), body)).rejects.toBe(error);

        expect(body).not.toHaveBeenCalled();
        expect(steps.slice(-4)).toEqual(['runTeardownProjects', 'runGlobalTeardown', 'stopServers', 'closeBrowsers']);
    });

    it('stops the web servers when a browser fails to launch, and runs no global setup', async () => {
        const error = new Error('browser failed');
        const { shardEnvironment, steps } = makeEnvironment({ runBrowsers: error });

        await expect(shardEnvironment.run(makeConfig(), () => Promise.resolve())).rejects.toBe(error);

        expect(steps).toEqual(['loadConfig', 'runBrowsers', 'startServers', 'stopServers', 'closeBrowsers']);
    });

    it('stops nothing when the Playwright config cannot be loaded', async () => {
        const error = new Error('bad config');
        const { shardEnvironment, steps } = makeEnvironment({ loadConfig: error });

        await expect(shardEnvironment.run(makeConfig(), () => Promise.resolve())).rejects.toBe(error);

        expect(steps).toEqual(['loadConfig']);
    });

    it('runs every teardown step, throws the first teardown error and reports the others', async () => {
        const teardownError = new Error('teardown project failed');
        const { shardEnvironment, steps, errors } = makeEnvironment({
            runTeardownProjects: teardownError,
            stopServers: new Error('server would not stop'),
        });

        await expect(shardEnvironment.run(makeConfig(), () => Promise.resolve())).rejects.toBe(teardownError);

        expect(steps.slice(-4)).toEqual(['runTeardownProjects', 'runGlobalTeardown', 'stopServers', 'closeBrowsers']);
        expect(errors).toHaveBeenCalledExactlyOnceWith('Teardown failed: server would not stop');
    });

    it('throws the body error and reports teardown errors when both fail', async () => {
        const error = new Error('batch loop failed');
        const { shardEnvironment, errors } = makeEnvironment({ closeBrowsers: new Error('browser would not close') });

        await expect(shardEnvironment.run(makeConfig(), () => Promise.reject(error))).rejects.toBe(error);

        expect(errors).toHaveBeenCalledExactlyOnceWith('Teardown failed: browser would not close');
    });

    it('reports a browser that fails to launch without waiting for the web servers to start', async () => {
        const error = new Error('browser failed');
        const { shardEnvironment, steps } = makeEnvironment({ runBrowsers: error }, ['startServers']);

        await expect(shardEnvironment.run(makeConfig(), () => Promise.resolve())).rejects.toBe(error);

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

        await expect(shardEnvironment.run(makeConfig(), () => Promise.resolve())).rejects.toBe(error);

        expect(steps.at(-1)).toBe('closeBrowsers');
    });

    it('runs global teardown when a teardown project fails', async () => {
        const error = new Error('teardown project failed');
        const { shardEnvironment, steps } = makeEnvironment({ runTeardownProjects: error });

        await expect(shardEnvironment.run(makeConfig(), () => Promise.resolve())).rejects.toBe(error);

        expect(steps).toContain('runGlobalTeardown');
    });
});
