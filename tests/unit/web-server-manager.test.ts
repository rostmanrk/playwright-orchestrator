import { describe, it, expect, vi } from 'vitest';
import { WebServerManager } from '../../packages/core/src/runner/web-server-manager.js';
import { TestExecutionReporter } from '../../packages/core/src/runner/test-execution-reporter.js';
import {
    createWebServer,
    type PlaywrightConfig,
    type WebServer,
    type WebServerOptions,
    type WebServerReporter,
} from '../../packages/core/src/helpers/playwright-internals.js';
import type { FullConfig } from 'playwright/test';

vi.mock('../../packages/core/src/helpers/playwright-internals.js', () => ({ createWebServer: vi.fn() }));

/** A web server whose `setup` returns `setup` */
function makeServer(setup: Promise<void> = Promise.resolve()) {
    return {
        setup: vi.fn<WebServer['setup']>(() => setup),
        teardown: vi.fn<WebServer['teardown']>(() => Promise.resolve()),
    };
}

/** A manager whose `createWebServer` returns `servers` in order */
function makeWebServerManager(servers: ReturnType<typeof makeServer>[]) {
    vi.mocked(createWebServer).mockReset();
    for (const server of servers) vi.mocked(createWebServer).mockReturnValueOnce(server);
    const reporter = new TestExecutionReporter();
    vi.spyOn(reporter, 'addLoading').mockImplementation(() => {});
    return { webServerManager: new WebServerManager(reporter), reporter };
}

function makePlaywrightConfig(webServers: WebServerOptions[]): PlaywrightConfig {
    return { config: {} as FullConfig, configDir: '/project', globalSetups: [], globalTeardowns: [], webServers };
}

describe('WebServerManager', () => {
    it('loads nothing and stops nothing when the config has no web servers', async () => {
        const { webServerManager } = makeWebServerManager([]);

        const { ready, stop } = webServerManager.start(makePlaywrightConfig([]));

        await expect(ready).resolves.toBeUndefined();
        await expect(stop()).resolves.toBeUndefined();
        expect(createWebServer).not.toHaveBeenCalled();
    });

    it('starts each server with its options and a default url, and is ready once all have started', async () => {
        const servers = [makeServer(), makeServer()];
        const { webServerManager, reporter } = makeWebServerManager(servers);

        const { ready } = webServerManager.start(
            makePlaywrightConfig([
                { command: 'serve', port: 3000 },
                { command: 'api', url: 'http://api.test' },
            ]),
        );

        await expect(ready).resolves.toBeUndefined();
        expect(createWebServer).toHaveBeenNthCalledWith(1, {
            command: 'serve',
            port: 3000,
            url: 'http://localhost:3000',
        });
        expect(createWebServer).toHaveBeenNthCalledWith(2, { command: 'api', url: 'http://api.test' });
        for (const server of servers) {
            expect(server.setup).toHaveBeenCalledWith('/project', expect.any(Object));
        }
        const serverOutput: WebServerReporter = servers[0].setup.mock.calls[0][1];
        const info = vi.spyOn(reporter, 'info').mockImplementation(() => {});
        const error = vi.spyOn(reporter, 'error').mockImplementation(() => {});
        serverOutput.onStdOut('out');
        serverOutput.onStdErr('err');
        expect(info).toHaveBeenCalledWith('out');
        expect(error).toHaveBeenCalledWith('err');
    });

    it('tears down every server while a server is still starting', async () => {
        const servers = [makeServer(new Promise(() => {})), makeServer()];
        const { webServerManager } = makeWebServerManager(servers);

        const { stop } = webServerManager.start(
            makePlaywrightConfig([
                { command: 'one', port: 1 },
                { command: 'two', port: 2 },
            ]),
        );
        await stop();

        for (const server of servers) {
            expect(server.teardown).toHaveBeenCalledOnce();
        }
    });

    it('rejects when a server fails to start, and tears down every server', async () => {
        const error = new Error('server failed');
        const servers = [makeServer(Promise.reject(error)), makeServer()];
        const { webServerManager } = makeWebServerManager(servers);

        const { ready, stop } = webServerManager.start(
            makePlaywrightConfig([
                { command: 'one', port: 1 },
                { command: 'two', port: 2 },
            ]),
        );

        await expect(ready).rejects.toBe(error);
        await stop();
        for (const server of servers) {
            expect(server.teardown).toHaveBeenCalledOnce();
        }
    });
});
