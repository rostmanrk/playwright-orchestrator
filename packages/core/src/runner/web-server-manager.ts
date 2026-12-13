import { inject, injectable } from 'inversify';
import { SYMBOLS } from '../symbols.js';
import { TestExecutionReporter } from './test-execution-reporter.js';
import type { EnvironmentPart } from './environment-part.js';
import { loadPlaywrightModule, type PlaywrightConfig } from '../helpers/playwright-config.js';

@injectable()
export class WebServerManager {
    constructor(@inject(SYMBOLS.TestExecutionReporter) private readonly reporter: TestExecutionReporter) {}

    /** Starts the config's web servers; `stop` also stops servers that are still starting */
    start(playwrightConfig: PlaywrightConfig): EnvironmentPart<void> {
        if (!playwrightConfig.webServers?.length) return { ready: Promise.resolve(), stop: () => Promise.resolve() };

        const { webServer } = loadPlaywrightModule('playwright/lib/plugins');

        const minimalReporter = {
            onStdOut: (text: string) => this.reporter.info(text),
            onStdErr: (text: string) => this.reporter.error(text),
        };

        const plugins = playwrightConfig.webServers.map((server: any) =>
            webServer({ ...server, url: server.url || `http://localhost:${server.port}` }),
        );

        const ready = Promise.all(
            plugins.map((plugin: any) => plugin.setup(null, playwrightConfig.configDir, minimalReporter)),
        ).then(() => {});
        this.reporter.addLoading('[ Starting web servers ]', ready);
        return {
            ready,
            stop: async () => {
                await Promise.all(plugins.map((plugin: any) => plugin.teardown()));
            },
        };
    }
}
