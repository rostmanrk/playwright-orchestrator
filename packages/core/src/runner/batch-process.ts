import { rm, writeFile } from 'node:fs/promises';
import { rmSync } from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import * as uuid from 'uuid';
import { inject, injectable } from 'inversify';
import type { TestItem, TestRunConfig, TestRunContext } from '../types/adapters.js';
import { SYMBOLS } from '../symbols.js';
import type { PlaywrightCli } from '../helpers/run-playwright.js';
import type { TestEventHandlerFactory } from './test-event-handler.js';
import { registerOnExit } from '../helpers/register-on-exit.js';
import { buildTestList, canSelectWithTestList } from '../helpers/test-list.js';
import { makeGrepPatterns } from '../helpers/regex.js';

export interface BatchContext {
    config: TestRunConfig;
    /** Browser server endpoints by project name */
    browsers: Record<string, string>;
    /** Aborting interrupts Playwright with SIGINT */
    signal: AbortSignal;
}

@injectable()
export class BatchProcess {
    private readonly testListFiles = new Set<string>();

    constructor(
        @inject(SYMBOLS.RunContext) private readonly runContext: TestRunContext,
        @inject(SYMBOLS.PlaywrightCli) private readonly playwrightCli: PlaywrightCli,
        @inject(SYMBOLS.TestEventHandlerFactory) private readonly testEventHandlerFactory: TestEventHandlerFactory,
    ) {
        registerOnExit(() => {
            for (const file of this.testListFiles) {
                rmSync(file, { force: true });
            }
            this.testListFiles.clear();
        });
    }

    /** Runs the batch in one Playwright process and records each test's result */
    async run(tests: TestItem[], batchNumber: number, { config, browsers, signal }: BatchContext): Promise<void> {
        const batchName = `Batch ${batchNumber}`;
        const { onData, onExit, batchResolver } = this.testEventHandlerFactory(tests, config, batchName);

        const batchId = uuid.v7();

        const batchArtifact = path.relative(process.cwd(), `${this.runContext.outputFolder}/${batchId}.zip`);
        const testListFile = path.join(tmpdir(), `playwright-orchestrator-${batchId}.test-list.txt`);
        this.testListFiles.add(testListFile);
        try {
            const selection = await this.selectTests(tests, testListFile);
            const exitCode = await this.playwrightCli
                .run(
                    this.buildArgs(tests, config, selection),
                    onData,
                    {
                        ...process.env,
                        PLAYWRIGHT_BLOB_OUTPUT_FILE: batchArtifact,
                        ...(config.configFile && {
                            PLAYWRIGHT_ORCHESTRATOR_BROWSERS: JSON.stringify(browsers),
                        }),
                        PLAYWRIGHT_ORCHESTRATOR_GROUPING: config.options.grouping,
                    },
                    signal,
                )
                .catch(async (err) => {
                    // Playwright never started: save the batch's tests as failed
                    await onExit(null);
                    throw err;
                });
            const allReported = await onExit(exitCode);
            if (allReported) {
                batchResolver.success();
            } else {
                batchResolver.fail();
            }
        } catch (err) {
            batchResolver.fail(err);
            throw err;
        } finally {
            await rm(testListFile, { force: true });
            this.testListFiles.delete(testListFile);
        }
    }

    /** Arguments that make Playwright run exactly the batch's tests */
    private async selectTests(tests: TestItem[], testListFile: string): Promise<string[]> {
        if (!this.playwrightCli.supportsTestList || !canSelectWithTestList(tests)) {
            return ['--grep', tests.flatMap(({ meta }) => makeGrepPatterns(meta)).join('|')];
        }
        await writeFile(testListFile, buildTestList(tests));
        return ['--test-list', testListFile];
    }

    private buildArgs(tests: TestItem[], config: TestRunConfig, selection: string[]): string[] {
        const args = [];
        const projects = new Set<string>();
        for (const test of tests) {
            for (const project of test.meta.projects) {
                projects.add(project);
            }
        }
        args.push(...selection);
        args.push(...config.args);
        args.push('--workers', '1');
        args.push('--reporter', 'blob,@playwright-orchestrator/core/test-result-reporter');
        for (const project of projects) {
            args.push('--project', project);
        }
        if (config.configFile) {
            args.push('--config', config.configFile);
        }
        return args;
    }
}
