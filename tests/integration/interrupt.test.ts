import { describe, it, expect, afterAll, beforeAll, vi } from 'vitest';
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { RunStatus, TestStatus } from '../../packages/core/src/types/test-info.js';
import type { TestRun } from '../../packages/core/src/types/adapters.js';
import { createRun, isRunning, orchestratorCli, readJson } from '../utils/cli.js';

const config = 'e2e/interrupt/playwright.config.ts';

let dir: string;

beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'interrupt-'));
});

afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
});

describe.each([
    ['SIGTERM', 143],
    ['SIGINT', 130],
] as const)('%s while tests run', (signal, expectedExitCode) => {
    it('stops Playwright, saves the interrupted test as failed and finishes the shard', async () => {
        const storage = join(dir, signal);
        const storageOptions = ['file', '--directory', storage];
        const marker = join(dir, `${signal}.marker.json`);
        const runId = await createRun(storageOptions, '--config', config);

        // Only the orchestrator gets the signal, as with `kill <pid>` or a container stop
        const run = spawn(
            process.execPath,
            [orchestratorCli, 'run', ...storageOptions, '--run-id', runId, '--output', join(dir, 'blob')],
            { env: { ...process.env, INTERRUPT_MARKER: marker }, stdio: 'ignore' },
        );
        const exited = new Promise<number | null>((resolve) => run.on('close', resolve));
        // The marker can be read while it is still being written
        const { worker, runner } = await vi.waitFor(() => readJson<{ worker: number; runner: number }>(marker), {
            timeout: 30_000,
            interval: 100,
        });

        run.kill(signal);

        expect(await exited).toBe(expectedExitCode);
        expect(isRunning(runner)).toBe(false);
        await vi.waitFor(() => expect(isRunning(worker)).toBe(false), { timeout: 5_000, interval: 100 });

        const testRun = await readJson<TestRun>(join(storage, `${runId}.config.json`));
        expect(testRun.status).toBe(RunStatus.Finished);
        expect(Object.values(testRun.shards).every((shard) => shard.finished)).toBe(true);

        const results = await readJson<{ testId: string; report: { status: TestStatus } }[]>(
            join(storage, `${runId}.results.json`),
        );
        expect(results).toEqual([
            expect.objectContaining({
                testId: 'interrupt.spec.ts > waits for interrupt',
                report: expect.objectContaining({ status: TestStatus.Failed }),
            }),
        ]);
    });
});
