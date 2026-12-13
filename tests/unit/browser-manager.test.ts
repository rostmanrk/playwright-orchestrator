import { describe, it, expect, vi } from 'vitest';
import playwright from 'playwright';
import { BrowserManager } from '../../packages/core/src/runner/browser-manager.js';
import { TestExecutionReporter } from '../../packages/core/src/runner/test-execution-reporter.js';
import { makeProject } from '../utils/factories.js';

vi.mock('playwright', () => ({
    default: { chromium: { launchServer: vi.fn() }, firefox: { launchServer: vi.fn() } },
}));

/** A browser server that reports `endpoint` and records its closing */
function makeBrowserServer(endpoint = 'ws://chromium') {
    return { wsEndpoint: () => endpoint, close: vi.fn(() => Promise.resolve()) };
}

function makeBrowserManager() {
    const reporter = new TestExecutionReporter();
    const errors = vi.spyOn(reporter, 'error').mockImplementation(() => {});
    vi.spyOn(reporter, 'addLoading').mockImplementation(() => {});
    return { browserManager: new BrowserManager(reporter), errors };
}

/** Starts the launch of a browser server that finishes when `resolve` is called */
function launchLater(browserServer: ReturnType<typeof makeBrowserServer>) {
    let resolve: () => void = () => {};
    const launched = new Promise<never>((resolveLaunch) => {
        resolve = () => resolveLaunch(browserServer as never);
    });
    vi.mocked(playwright.chromium.launchServer).mockReturnValueOnce(launched);
    return resolve;
}

describe('BrowserManager', () => {
    it('gives the endpoint of each project that names a browser and skips the others', async () => {
        const { browserManager } = makeBrowserManager();
        vi.mocked(playwright.chromium.launchServer).mockResolvedValue(makeBrowserServer('ws://chromium') as never);
        vi.mocked(playwright.firefox.launchServer).mockResolvedValue(makeBrowserServer('ws://firefox') as never);
        const launchOptions = { headless: true };

        const { ready } = browserManager.start([
            makeProject('chrome', { use: { browserName: 'chromium', launchOptions } }),
            makeProject('fox', { use: { defaultBrowserType: 'firefox' } }),
            makeProject('setup'),
        ]);

        await expect(ready).resolves.toEqual({ chrome: 'ws://chromium', fox: 'ws://firefox' });
        expect(playwright.chromium.launchServer).toHaveBeenCalledWith(launchOptions);
    });

    it('rejects with the launch error, reports it and closes the browsers that launched', async () => {
        const { browserManager, errors } = makeBrowserManager();
        const launched = makeBrowserServer();
        const error = new Error('no such browser');
        vi.mocked(playwright.chromium.launchServer).mockResolvedValueOnce(launched as never);
        vi.mocked(playwright.firefox.launchServer).mockRejectedValueOnce(error);

        const { ready, stop } = browserManager.start([
            makeProject('chrome', { use: { browserName: 'chromium' } }),
            makeProject('fox', { use: { browserName: 'firefox' } }),
        ]);

        await expect(ready).rejects.toBe(error);
        await stop();
        expect(errors).toHaveBeenCalledExactlyOnceWith('Failed to launch browser for project "fox": no such browser');
        expect(launched.close).toHaveBeenCalledOnce();
    });

    it('waits for a launch that is still running before closing its browser', async () => {
        const { browserManager } = makeBrowserManager();
        const browserServer = makeBrowserServer();
        const finishLaunch = launchLater(browserServer);

        const { stop } = browserManager.start([makeProject('chrome', { use: { browserName: 'chromium' } })]);
        const stopping = stop();
        await Promise.resolve();

        expect(browserServer.close).not.toHaveBeenCalled();
        finishLaunch();
        await stopping;
        expect(browserServer.close).toHaveBeenCalledOnce();
    });

    it('stops without closing anything when no project names a browser', async () => {
        const { browserManager } = makeBrowserManager();

        const { ready, stop } = browserManager.start([makeProject('setup')]);

        await expect(ready).resolves.toEqual({});
        await expect(stop()).resolves.toBeUndefined();
    });
});
