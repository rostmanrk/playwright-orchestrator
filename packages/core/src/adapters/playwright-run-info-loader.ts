import { inject, injectable } from 'inversify';
import type { RunInfoLoader } from './run-info-loader.js';
import type { ReporterTestRunInfo } from '../types/test-info.js';
import type { PlaywrightCli } from '../helpers/run-playwright.js';
import { SYMBOLS } from '../symbols.js';

@injectable()
export class PlaywrightRunInfoLoader implements RunInfoLoader {
    constructor(@inject(SYMBOLS.PlaywrightCli) private readonly playwrightCli: PlaywrightCli) {}

    async load(args: string[]): Promise<ReporterTestRunInfo> {
        let parsedRunInfo: ReporterTestRunInfo | null = null;
        let stdout = '';
        await this.playwrightCli.run(
            [...args, '--list', '--reporter', '@playwright-orchestrator/core/run-info-reporter'],
            (line, isError) => {
                if (isError) {
                    console.error(line);
                } else {
                    stdout += `${line}\n`;
                    try {
                        const value = JSON.parse(line) as ReporterTestRunInfo;
                        if (value.config && value.testRun) {
                            parsedRunInfo = value;
                        }
                    } catch {}
                }
            },
        );
        if (!parsedRunInfo) {
            throw new Error(`Failed to load run info. Output:\n${stdout}`);
        }
        return parsedRunInfo;
    }
}
