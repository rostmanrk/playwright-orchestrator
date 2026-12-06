import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { TestItem } from '../../packages/core/src/types/adapters.js';
import { createRun, readJson, runCli } from '../utils/cli.js';

let storageDir: string;
let queue: TestItem[];

beforeAll(async () => {
    storageDir = await mkdtemp(join(tmpdir(), 'serial-detection-'));
    const storageOptions = ['file', '--directory', storageDir];

    const init = await runCli(['init', ...storageOptions]);
    expect(init.stdout, `init failed: ${init.stderr}`).toBeTruthy();

    const runId = await createRun(storageOptions, '--config', 'tests-playwright.config.ts');
    queue = await readJson<TestItem[]>(join(storageDir, `${runId}.queue.json`));
});

afterAll(async () => {
    await rm(storageDir, { recursive: true, force: true });
});

function findSerialItem(file: string): TestItem {
    const serialItem = queue.find((test) => test.meta.file === file && test.meta.children !== undefined);
    expect(serialItem, `no serial item for ${file}`).toBeDefined();
    return serialItem!;
}

describe('serial detection integration', () => {
    it('creates a run with file storage', () => {
        expect(queue.length).toBeGreaterThan(0);
    });

    it('groups nested serial suite into a single test item with children', () => {
        expect(findSerialItem('serial.spec.ts').meta.children!.length).toBe(2);
    });

    it('groups file-level serial suite into a single test item with children', () => {
        expect(findSerialItem('serial-top-level.spec.ts').meta.children!.length).toBe(2);
    });

    it('does not add children to non-serial tests', () => {
        const basicTests = queue.filter((test) => test.meta.file === 'basic-case.spec.ts');
        expect(basicTests.length).toBeGreaterThan(0);
        expect(basicTests.every((test) => test.meta.children === undefined)).toBe(true);
    });

    it('sums child timeouts for serial suite items', () => {
        // two children × 30s default timeout (test.setTimeout is runtime-only, not visible at --list time)
        expect(findSerialItem('serial.spec.ts').timeout).toBe(60_000);
    });
});
