import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { TestStatus } from '../../packages/core/src/types/test-info.js';
import type { TestReport } from '../../packages/core/src/types/reporter.js';
import { createRun, readJson, runCli } from '../utils/cli.js';

let tempDir: string;

beforeAll(async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'serial-children-'));
});

afterAll(async () => {
    await rm(tempDir, { recursive: true, force: true });
});

describe('serial children with the same title', () => {
    it('passes a serial group whose children share a title with each other and with a test in the same batch', async () => {
        const storageOptions = ['file', '--directory', join(tempDir, 'storage')];
        const runId = await createRun(
            storageOptions,
            '--config',
            'e2e/serial-children/playwright.config.ts',
            '--batch-mode',
            'count',
            '--batch-target',
            '2',
        );

        const run = await runCli(['run', ...storageOptions, '--run-id', runId, '--output', join(tempDir, 'blobs')]);

        expect(run.stderr).not.toMatch(/did not report a result/);
        const results = await readJson<{ testId: string; report: TestReport }[]>(
            join(tempDir, 'storage', `${runId}.results.json`),
        );
        expect(Object.fromEntries(results.map(({ testId, report }) => [testId, report.status]))).toEqual({
            'same-title.spec.ts > flow': TestStatus.Passed,
            'same-title.spec.ts > step': TestStatus.Passed,
        });
    });
});
