import { describe, it, expect, vi } from 'vitest';
import { GlobalSetupManager } from '../../packages/core/src/runner/global-setup-manager.js';
import { TestExecutionReporter } from '../../packages/core/src/runner/test-execution-reporter.js';
import type { FullConfig } from 'playwright/test';
import { getGlobalHookLoader, type PlaywrightConfig } from '../../packages/core/src/helpers/playwright-internals.js';

vi.mock('../../packages/core/src/helpers/playwright-internals.js', () => ({ getGlobalHookLoader: vi.fn() }));

interface HookResults {
    /** What each setup file returns: `returns` makes it return a teardown function, `fails` makes it throw */
    setups?: Record<string, 'returns' | 'fails' | 'nothing'>;
}

/**
 * A manager whose hooks record `setup:<file>`, `teardown:<file>` and `returned:<file>` in `steps`; every
 * file loads a setup hook and a teardown hook
 */
function makeGlobalSetupManager({ setups = {} }: HookResults = {}) {
    const steps: string[] = [];
    const config = { name: 'playwright config' } as unknown as FullConfig;
    vi.mocked(getGlobalHookLoader).mockReturnValue((_playwrightConfig, file) =>
        Promise.resolve(((givenConfig: unknown) => {
            expect(givenConfig).toBe(config);
            if (file.startsWith('teardown')) {
                steps.push(`teardown:${file}`);
                return undefined;
            }
            steps.push(`setup:${file}`);
            const behavior = setups[file] ?? 'nothing';
            if (behavior === 'fails') throw new Error(`${file} failed`);
            if (behavior === 'returns') return () => void steps.push(`returned:${file}`);
            return 'not a function';
        }) as never),
    );
    const reporter = new TestExecutionReporter();
    const addLoading = vi.spyOn(reporter, 'addLoading').mockImplementation(() => {});
    const playwrightConfig = (globalSetups: string[], globalTeardowns: string[]): PlaywrightConfig => ({
        config,
        configDir: '',
        globalSetups,
        globalTeardowns,
        webServers: [],
    });
    return { globalSetupManager: new GlobalSetupManager(reporter), steps, addLoading, playwrightConfig };
}

describe('GlobalSetupManager', () => {
    it('runs the setup files in order, then the returned functions in reverse and the teardown files in order', async () => {
        const { globalSetupManager, steps, playwrightConfig } = makeGlobalSetupManager({
            setups: { 'one.ts': 'returns', 'two.ts': 'returns' },
        });

        const { ready, stop } = globalSetupManager.start(
            playwrightConfig(['one.ts', 'two.ts'], ['teardown-a.ts', 'teardown-b.ts']),
        );
        await ready;
        await stop();

        expect(steps).toEqual([
            'setup:one.ts',
            'setup:two.ts',
            'returned:two.ts',
            'returned:one.ts',
            'teardown:teardown-a.ts',
            'teardown:teardown-b.ts',
        ]);
    });

    it('adds nothing to stop for a setup file that returns something other than a function', async () => {
        const { globalSetupManager, steps, addLoading, playwrightConfig } = makeGlobalSetupManager();

        const { ready, stop } = globalSetupManager.start(playwrightConfig(['one.ts'], []));
        await ready;
        await stop();

        expect(steps).toEqual(['setup:one.ts']);
        expect(addLoading).toHaveBeenCalledExactlyOnceWith('[ Running global setup ]', expect.any(Promise));
    });

    it('rejects when a setup file fails, and still stops what the earlier files returned and runs the teardown files', async () => {
        const { globalSetupManager, steps, playwrightConfig } = makeGlobalSetupManager({
            setups: { 'one.ts': 'returns', 'two.ts': 'fails' },
        });

        const { ready, stop } = globalSetupManager.start(playwrightConfig(['one.ts', 'two.ts'], ['teardown-a.ts']));

        await expect(ready).rejects.toThrow('two.ts failed');
        await stop();
        expect(steps).toEqual(['setup:one.ts', 'setup:two.ts', 'returned:one.ts', 'teardown:teardown-a.ts']);
    });

    it('shows no loading line and resolves when there is nothing to run', async () => {
        const { globalSetupManager, addLoading, playwrightConfig } = makeGlobalSetupManager();

        const { ready, stop } = globalSetupManager.start(playwrightConfig([], []));

        await expect(ready).resolves.toBeUndefined();
        await expect(stop()).resolves.toBeUndefined();
        expect(addLoading).not.toHaveBeenCalled();
    });

    it('stops only after the setup files still running have finished', async () => {
        const { globalSetupManager, steps, playwrightConfig } = makeGlobalSetupManager();
        let finishSetup = () => {};
        vi.mocked(getGlobalHookLoader).mockReturnValue((_playwrightConfig, file) =>
            Promise.resolve((() => {
                if (file === 'teardown.ts') return void steps.push('teardown');
                return new Promise<void>((resolve) => {
                    finishSetup = () => {
                        steps.push('setup finished');
                        resolve();
                    };
                });
            }) as never),
        );

        const stopping = globalSetupManager.start(playwrightConfig(['slow.ts'], ['teardown.ts'])).stop();
        await new Promise((resolve) => setTimeout(resolve, 0));

        expect(steps).toEqual([]);
        finishSetup();
        await stopping;
        expect(steps).toEqual(['setup finished', 'teardown']);
    });

    it('rejects when the global hook loader cannot be loaded, and stops without running anything', async () => {
        const { globalSetupManager, addLoading, playwrightConfig } = makeGlobalSetupManager();
        const error = new Error('no hook loader');
        vi.mocked(getGlobalHookLoader).mockImplementation(() => {
            throw error;
        });

        const { ready, stop } = globalSetupManager.start(playwrightConfig([], []));

        await expect(ready).rejects.toBe(error);
        await expect(stop()).resolves.toBeUndefined();
        expect(addLoading).not.toHaveBeenCalled();
    });
});
