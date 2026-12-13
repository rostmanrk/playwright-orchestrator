import { describe, it, expect, vi } from 'vitest';
import { SetupProjectManager } from '../../packages/core/src/runner/setup-project-manager.js';
import { TestExecutionReporter } from '../../packages/core/src/runner/test-execution-reporter.js';
import type { Environment } from '../../packages/core/src/runner/shard-environment.js';
import type { Project } from '../../packages/core/src/types/test-info.js';
import { makeConfig, makeProject } from '../utils/factories.js';

/** An environment whose Playwright records its arguments and exits with the code of the `--project` it runs */
function makeEnvironment(projects: Project[], args: string[] = [], exitCodes: Record<string, number> = {}) {
    const runs: string[][] = [];
    const environment: Environment = {
        config: makeConfig({ projects, args }),
        playwright: {
            supportsTestList: false,
            run: (runArgs) => {
                runs.push(runArgs);
                return Promise.resolve(exitCodes[runArgs[runArgs.indexOf('--project') + 1]] ?? 0);
            },
        },
    };
    return { environment, runs };
}

function makeSetupProjectManager() {
    const reporter = new TestExecutionReporter();
    vi.spyOn(reporter, 'addLoading').mockImplementation(() => {});
    return new SetupProjectManager(reporter);
}

describe('SetupProjectManager', () => {
    it('runs the setup projects in dependency order, keeping the other arguments', async () => {
        const { environment, runs } = makeEnvironment(
            [
                makeProject('tests', { dependencies: ['seed'] }),
                makeProject('seed', { dependencies: ['auth'] }),
                makeProject('auth'),
            ],
            ['--project', 'tests', '--headed'],
        );

        await makeSetupProjectManager().start(environment).ready;

        expect(runs).toEqual([
            ['--project', 'auth', '--reporter', 'list', '--headed'],
            ['--project', 'seed', '--reporter', 'list', '--headed'],
        ]);
    });

    it('runs nothing when no project has dependencies or a teardown', async () => {
        const { environment, runs } = makeEnvironment([makeProject('tests')]);
        const { ready, stop } = makeSetupProjectManager().start(environment);

        await ready;
        await stop();

        expect(runs).toEqual([]);
    });

    it('rejects when a setup project fails, and stop still runs the teardown projects', async () => {
        const { environment, runs } = makeEnvironment(
            [makeProject('tests', { dependencies: ['auth'] }), makeProject('auth', { teardown: 'cleanup' })],
            [],
            { auth: 1 },
        );
        const { ready, stop } = makeSetupProjectManager().start(environment);

        await expect(ready).rejects.toThrow('Project "auth" failed with exit code 1');
        await stop();

        expect(runs).toEqual([
            ['--project', 'auth', '--reporter', 'list'],
            ['--project', 'cleanup', '--reporter', 'list'],
        ]);
    });

    it('stops by running each teardown project once, in reverse order of first mention', async () => {
        const { environment, runs } = makeEnvironment([
            makeProject('first', { teardown: 'cleanup-a' }),
            makeProject('second', { teardown: 'cleanup-b' }),
            makeProject('third', { teardown: 'cleanup-a' }),
        ]);

        await makeSetupProjectManager().start(environment).stop();

        expect(runs.map((runArgs) => runArgs[1])).toEqual(['cleanup-b', 'cleanup-a']);
    });

    it('stops only after the setup projects still running have finished', async () => {
        const { environment, runs } = makeEnvironment([
            makeProject('tests', { dependencies: ['auth'] }),
            makeProject('auth', { teardown: 'cleanup' }),
        ]);
        let finishSetup = () => {};
        const run = environment.playwright.run;
        environment.playwright.run = (runArgs) =>
            runArgs[1] === 'auth'
                ? new Promise((resolve) => {
                      runs.push(runArgs);
                      finishSetup = () => resolve(0);
                  })
                : run(runArgs);

        const stopping = makeSetupProjectManager().start(environment).stop();
        await Promise.resolve();

        expect(runs.map((runArgs) => runArgs[1])).toEqual(['auth']);
        finishSetup();
        await stopping;
        expect(runs.map((runArgs) => runArgs[1])).toEqual(['auth', 'cleanup']);
    });

    it('rejects when the setup projects depend on each other in a circle', async () => {
        const { environment } = makeEnvironment([
            makeProject('auth', { dependencies: ['seed'] }),
            makeProject('seed', { dependencies: ['auth'] }),
        ]);

        await expect(makeSetupProjectManager().start(environment).ready).rejects.toThrow(
            'Circular dependency detected among setup projects',
        );
    });
});
