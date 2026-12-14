import { inject, injectable } from 'inversify';
import { SYMBOLS } from '../symbols.js';
import { TestExecutionReporter } from './test-execution-reporter.js';
import type { EnvironmentPart } from './environment-part.js';
import { createWebServer, type PlaywrightConfig, type WebServerReporter } from '../helpers/playwright-internals.js';

@injectable()
export class WebServerManager {
    constructor(@inject(SYMBOLS.TestExecutionReporter) private readonly reporter: TestExecutionReporter) {}

    /** Starts the config's web servers; `stop` also stops servers that are still starting */
    start(playwrightConfig: PlaywrightConfig): EnvironmentPart<void> {
        if (!playwrightConfig.webServers?.length) return { ready: Promise.resolve(), stop: () => Promise.resolve() };

        const serverOutput: WebServerReporter = {
            onStdOut: (text: string) => this.reporter.info(text),
            onStdErr: (text: string) => this.reporter.error(text),
        };

        const servers = playwrightConfig.webServers.map((server) =>
            createWebServer({ ...server, url: server.url || `http://localhost:${server.port}` }),
        );

        const ready = Promise.all(servers.map((server) => server.setup(playwrightConfig.configDir, serverOutput))).then(
            () => {},
        );
        this.reporter.addLoading('[ Starting web servers ]', ready);
        return {
            ready,
            stop: async () => {
                await Promise.all(servers.map((server) => server.teardown()));
            },
        };
    }
}
