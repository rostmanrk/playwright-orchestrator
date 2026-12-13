import { inject, injectable } from 'inversify';
import playwright, { BrowserServer } from 'playwright';
import type { Project } from '../types/test-info.js';
import { TestExecutionReporter } from './test-execution-reporter.js';
import type { EnvironmentPart } from './environment-part.js';
import { SYMBOLS } from '../symbols.js';
import { toError } from '../helpers/error.js';

@injectable()
export class BrowserManager {
    constructor(@inject(SYMBOLS.TestExecutionReporter) private readonly reporter: TestExecutionReporter) {}

    /**
     * Launches a browser server for each project that names a browser; `ready` gives each such project's endpoint.
     * `stop` waits for launches still running, then closes every browser that launched.
     */
    start(projects: Project[]): EnvironmentPart<Record<string, string>> {
        const launches = Promise.allSettled(projects.map((project) => this.launch(project)));
        return {
            ready: launches.then((results) => {
                const endpoints: Record<string, string> = {};
                for (const result of results) {
                    if (result.status === 'rejected') throw result.reason;
                    if (result.value) endpoints[result.value.projectName] = result.value.browser.wsEndpoint();
                }
                return endpoints;
            }),
            stop: async () => {
                const results = await launches;
                const launched = results.flatMap((result) =>
                    result.status === 'fulfilled' && result.value ? [result.value.browser] : [],
                );
                await Promise.all(launched.map((browser) => browser.close()));
            },
        };
    }

    private async launch(project: Project): Promise<{ projectName: string; browser: BrowserServer } | undefined> {
        const browserType = project.use?.browserName ?? project.use?.defaultBrowserType;
        if (!browserType) return undefined;
        try {
            const launching = playwright[browserType].launchServer(project.use?.launchOptions);
            this.reporter.addLoading(
                `[ Setting up browser for project "${project.name}" with type: ${browserType} ]`,
                launching,
            );
            return { projectName: project.name, browser: await launching };
        } catch (error) {
            this.reporter.error(`Failed to launch browser for project "${project.name}": ${toError(error).message}`);
            throw error;
        }
    }
}
