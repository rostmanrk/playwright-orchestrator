import { expect, vi } from 'vitest';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import type { TestRunReport } from '../../packages/core/src/types/reporter.js';
import { TestStatus } from '../../packages/core/src/types/test-info.js';
import { createRun, kill, orchestratorCli, readJson, runCli } from './cli.js';

const shiftClock = pathToFileURL(resolve('tests/utils/shift-clock.mjs')).href;
const HOUR = 60 * 60 * 1000;
const fixtureFolder = 'e2e/abandoned';

/**
 * A shard is killed while running a test, so the test stays claimed without a result. Another shard finishes
 * the run, and a repeat run, an hour later by its clock, queues the abandoned test again and runs it.
 */
export async function testAbandonedClaims(storageOptions: string[]) {
    const dir = await mkdtemp(join(tmpdir(), 'abandoned-'));
    try {
        const init = await runCli(['init', ...storageOptions]);
        expect(init.code, `init failed: ${init.stderr}`).toBe(0);
        const runId = await createRun(storageOptions, '--config', `${fixtureFolder}/playwright.config.ts`);
        const runArgs = (...args: string[]) => [
            'run',
            ...storageOptions,
            '--run-id',
            runId,
            '--output',
            join(dir, 'blob'),
            ...args,
        ];

        const marker = join(dir, 'marker.json');
        const killed = spawn(process.execPath, [orchestratorCli, ...runArgs('--shard-id', 'killed')], {
            env: { ...process.env, ABANDONED_MARKER: marker },
            stdio: 'ignore',
        });
        const exited = new Promise((resolve) => killed.on('close', resolve));
        await vi.waitFor(() => expect(existsSync(marker)).toBe(true), { timeout: 60_000, interval: 100 });
        const { worker, runner } = await readJson<{ worker: number; runner: number }>(marker);
        // As with an OOM kill or a lost node: nothing gets to clean up or save results
        killed.kill('SIGKILL');
        kill(runner);
        kill(worker);
        await exited;

        const finishing = await runCli(runArgs('--shard-id', 'finishing'));
        expect(finishing.code, `finishing shard failed: ${finishing.stderr}`).toBe(0);

        const repeat = await runCli(runArgs('--shard-id', 'repeat'), {
            env: { ...process.env, NODE_OPTIONS: `--import ${shiftClock}`, CLOCK_OFFSET_MS: String(HOUR) },
        });
        expect(repeat.code, `repeat run failed: ${repeat.stderr}`).toBe(0);

        const report = await runCli(['create-report', ...storageOptions, '--reporter', 'json', '--run-id', runId]);
        const { tests } = JSON.parse(report.stdout) as TestRunReport;
        expect(tests.map(({ title, status }) => ({ title, status }))).toEqual([
            { title: 'abandoned.spec.ts > runs again after its shard is killed', status: TestStatus.Passed },
        ]);
    } finally {
        await rm(dir, { recursive: true, force: true });
        // The killed shard had no chance to remove its temporary Playwright config
        for (const file of await readdir(fixtureFolder)) {
            if (file.endsWith('.config.tmp.ts')) await rm(join(fixtureFolder, file), { force: true });
        }
    }
}
