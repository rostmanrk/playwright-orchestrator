import { describe, it, expect, vi } from 'vitest';
import { WebServerManager } from '../../packages/core/src/runner/web-server-manager.js';
import { TestExecutionReporter } from '../../packages/core/src/runner/test-execution-reporter.js';
import { loadPlaywrightModule, type PlaywrightConfig } from '../../packages/core/src/helpers/playwright-config.js';

vi.mock('../../packages/core/src/helpers/playwright-config.js', () => ({ loadPlaywrightModule: vi.fn() }));

/** A web server plugin whose `setup` returns `setup` */
function makePlugin(setup: Promise<void> = Promise.resolve()) {
    return { setup: vi.fn(() => setup), teardown: vi.fn(() => Promise.resolve()) };
}

/** A manager whose `webServer` plugin factory returns `plugins` in order */
function makeWebServerManager(plugins: ReturnType<typeof makePlugin>[]) {
    const webServer = vi.fn();
    for (const plugin of plugins) webServer.mockReturnValueOnce(plugin);
    vi.mocked(loadPlaywrightModule).mockReturnValue({ webServer });
    const reporter = new TestExecutionReporter();
    vi.spyOn(reporter, 'addLoading').mockImplementation(() => {});
    return { webServerManager: new WebServerManager(reporter), webServer, reporter };
}

function makePlaywrightConfig(webServers: unknown[]): PlaywrightConfig {
    return { config: {}, configDir: '/project', globalSetups: [], globalTeardowns: [], webServers };
}

describe('WebServerManager', () => {
    it('loads nothing and stops nothing when the config has no web servers', async () => {
        vi.mocked(loadPlaywrightModule).mockClear();
        const { webServerManager } = makeWebServerManager([]);

        const { ready, stop } = webServerManager.start(makePlaywrightConfig([]));

        await expect(ready).resolves.toBeUndefined();
        await expect(stop()).resolves.toBeUndefined();
        expect(loadPlaywrightModule).not.toHaveBeenCalled();
    });

    it('starts each server with its options and a default url, and is ready once all have started', async () => {
        const plugins = [makePlugin(), makePlugin()];
        const { webServerManager, webServer, reporter } = makeWebServerManager(plugins);

        const { ready } = webServerManager.start(
            makePlaywrightConfig([
                { command: 'serve', port: 3000 },
                { command: 'api', url: 'http://api.test' },
            ]),
        );

        await expect(ready).resolves.toBeUndefined();
        expect(webServer).toHaveBeenNthCalledWith(1, { command: 'serve', port: 3000, url: 'http://localhost:3000' });
        expect(webServer).toHaveBeenNthCalledWith(2, { command: 'api', url: 'http://api.test' });
        for (const plugin of plugins) {
            expect(plugin.setup).toHaveBeenCalledWith(null, '/project', expect.any(Object));
        }
        const minimalReporter = plugins[0].setup.mock.calls[0] as unknown as [
            null,
            string,
            Record<string, (text: string) => void>,
        ];
        const info = vi.spyOn(reporter, 'info').mockImplementation(() => {});
        const error = vi.spyOn(reporter, 'error').mockImplementation(() => {});
        minimalReporter[2].onStdOut('out');
        minimalReporter[2].onStdErr('err');
        expect(info).toHaveBeenCalledWith('out');
        expect(error).toHaveBeenCalledWith('err');
    });

    it('tears down every server while a server is still starting', async () => {
        const plugins = [makePlugin(new Promise(() => {})), makePlugin()];
        const { webServerManager } = makeWebServerManager(plugins);

        const { stop } = webServerManager.start(makePlaywrightConfig([{ port: 1 }, { port: 2 }]));
        await stop();

        for (const plugin of plugins) {
            expect(plugin.teardown).toHaveBeenCalledOnce();
        }
    });

    it('rejects when a server fails to start, and tears down every server', async () => {
        const error = new Error('server failed');
        const plugins = [makePlugin(Promise.reject(error)), makePlugin()];
        const { webServerManager } = makeWebServerManager(plugins);

        const { ready, stop } = webServerManager.start(makePlaywrightConfig([{ port: 1 }, { port: 2 }]));

        await expect(ready).rejects.toBe(error);
        await stop();
        for (const plugin of plugins) {
            expect(plugin.teardown).toHaveBeenCalledOnce();
        }
    });
});
