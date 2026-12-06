import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { runCli } from '../utils/cli.js';

let storageDir: string;

beforeAll(async () => {
    storageDir = await mkdtemp(join(tmpdir(), 'batch-mode-'));
});

afterAll(async () => {
    await rm(storageDir, { recursive: true, force: true });
});

function createWithArgs(args: string[]) {
    return runCli(['create', 'file', '--directory', storageDir, ...args], {
        env: {
            ...process.env,
            VSCODE_INSPECTOR_OPTIONS: undefined,
        },
    });
}

describe.each([
    ['time', '30'],
    ['count', '5'],
] as const)('batch-mode %s', (batchMode, batchTarget) => {
    it('without batch-target fails with required error', async () => {
        const result = await createWithArgs(['--batch-mode', batchMode]);
        expect(result.stderr).toContain(`--batch-target is required when --batch-mode is '${batchMode}'`);
    });

    it('with batch-target succeeds and returns a run id', async () => {
        const result = await createWithArgs(['--batch-mode', batchMode, '--batch-target', batchTarget]);
        expect(result.stderr).toBe('');
        expect(result.stdout.trim()).toMatch(/^[0-9a-f-]{36}$/);
    });
});
