import { expect } from 'vitest';
import type { SpawnOptions } from 'node:child_process';
import { createRequire } from 'node:module';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { spawnAsync } from '../../packages/core/src/helpers/spawn.js';

const require = createRequire(join(process.cwd(), 'package.json'));

/** The built orchestrator CLI: run `pnpm typecheck` first so its dist is current */
export const orchestratorCli = require.resolve('@playwright-orchestrator/core/cli');
export const playwrightCli = join(dirname(require.resolve('@playwright/test/package.json')), 'cli.js');

/** Runs the orchestrator CLI, e.g. `runCli(['create', 'file', '--directory', dir])` */
export function runCli(args: string[], options?: SpawnOptions) {
    return spawnAsync(process.execPath, [orchestratorCli, ...args], options);
}

/** Runs `create` and returns the new run's ID */
export async function createRun(storageOptions: string[], ...args: string[]): Promise<string> {
    const create = await runCli(['create', ...storageOptions, ...args]);
    const runId = create.stdout.trim();
    expect(runId, `create failed: ${create.stderr}`).toBeTruthy();
    return runId;
}

export async function readJson<T>(file: string): Promise<T> {
    return JSON.parse(await readFile(file, 'utf-8')) as T;
}

/** Sends SIGKILL, ignoring a process that has already exited */
export function kill(pid: number) {
    try {
        process.kill(pid, 'SIGKILL');
    } catch {
        // Already exited
    }
}

export function isRunning(pid: number): boolean {
    try {
        process.kill(pid, 0);
        return true;
    } catch {
        return false;
    }
}
