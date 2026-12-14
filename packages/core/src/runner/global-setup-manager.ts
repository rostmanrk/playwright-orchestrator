import { inject, injectable } from 'inversify';
import { SYMBOLS } from '../symbols.js';
import { TestExecutionReporter } from './test-execution-reporter.js';
import type { EnvironmentPart } from './environment-part.js';
import { getGlobalHookLoader, type GlobalTeardown, type PlaywrightConfig } from '../helpers/playwright-internals.js';

@injectable()
export class GlobalSetupManager {
    constructor(@inject(SYMBOLS.TestExecutionReporter) private readonly reporter: TestExecutionReporter) {}

    /**
     * Runs the config's global setup files. `stop` runs the functions they returned, in reverse, then the global
     * teardown files, also after a setup file failed.
     */
    start(playwrightConfig: PlaywrightConfig): EnvironmentPart<void> {
        const hookLoader = Promise.resolve().then(() => getGlobalHookLoader());
        const returnedTeardowns: GlobalTeardown[] = [];
        const runSetups = async () => {
            const loadGlobalHook = await hookLoader;
            for (const file of playwrightConfig.globalSetups) {
                const setupHook = await loadGlobalHook(playwrightConfig, file);
                const teardown = await setupHook(playwrightConfig.config);
                if (typeof teardown === 'function') returnedTeardowns.push(teardown);
            }
        };
        const runTeardowns = async () => {
            const loadGlobalHook = await hookLoader;
            for (const teardown of [...returnedTeardowns].reverse()) {
                await teardown();
            }
            for (const file of playwrightConfig.globalTeardowns ?? []) {
                const teardownHook = await loadGlobalHook(playwrightConfig, file);
                await teardownHook(playwrightConfig.config);
            }
        };
        const ready = playwrightConfig.globalSetups?.length
            ? this.showLoading('[ Running global setup ]', runSetups())
            : hookLoader.then(() => {});
        return {
            ready,
            stop: async () => {
                await ready.catch(() => {});
                if (playwrightConfig.globalTeardowns?.length || returnedTeardowns.length) {
                    await this.showLoading('[ Running global teardown ]', runTeardowns());
                }
            },
        };
    }

    private showLoading(message: string, running: Promise<void>): Promise<void> {
        this.reporter.addLoading(message, running);
        return running;
    }
}
