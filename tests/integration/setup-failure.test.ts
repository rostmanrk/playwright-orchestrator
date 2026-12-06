import { describe, it, expect, afterAll, beforeAll } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { RunStatus } from '../../packages/core/src/types/test-info.js';
import type { TestRun } from '../../packages/core/src/types/adapters.js';
import { createRun, readJson, runCli } from '../utils/cli.js';

const config = 'e2e/setup-failure/playwright.config.ts';

let dir: string;

beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'setup-failure-'));
});

afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
});

describe('global setup failure', () => {
    it('runs global teardown and finishes the shard', async () => {
        const storage = join(dir, 'storage');
        const storageOptions = ['file', '--directory', storage];
        const marker = join(dir, 'teardown.marker');
        const runId = await createRun(storageOptions, '--config', config);

        const run = await runCli(['run', ...storageOptions, '--run-id', runId, '--output', join(dir, 'blob')], {
            env: { ...process.env, TEARDOWN_MARKER: marker },
        });

        expect(run.stderr).toContain('global setup failed');
        expect(existsSync(marker)).toBe(true);
        const testRun = await readJson<TestRun>(join(storage, `${runId}.config.json`));
        expect(testRun.status).toBe(RunStatus.Finished);
        expect(Object.values(testRun.shards).every((shard) => shard.finished)).toBe(true);
    });
});
