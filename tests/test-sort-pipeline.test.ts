import { describe, it, expect, vi } from 'vitest';
import { BaseTestRunCreator } from '../packages/core/src/adapters/base-test-run-creator.js';
import type { TestItem, TestSortItem, TestRun, BaseOptions } from '../packages/core/src/types/adapters.js';
import { Grouping, BatchMode } from '../packages/core/src/types/adapters.js';
import type { Project, ReporterTestRunInfo } from '../packages/core/src/types/test-info.js';

class TestableCreator extends BaseTestRunCreator {
    testInfoMap: Map<string, TestSortItem> = new Map();
    savedTests: TestItem[] = [];
    savedRun?: TestRun;

    loadTestInfos(_tests: TestItem[]): Promise<Map<string, TestSortItem>> {
        return Promise.resolve(this.testInfoMap);
    }

    saveRunData(_runId: string, run: TestRun, tests: TestItem[]): Promise<void> {
        this.savedTests = tests;
        this.savedRun = run;
        return Promise.resolve();
    }
}

function makeRunInfo(testRun: ReporterTestRunInfo['testRun'], projects: Project[] = []): ReporterTestRunInfo {
    return { testRun, config: { workers: 1, projects } };
}

function makeOptions(overrides: Partial<BaseOptions> = {}): BaseOptions {
    return {
        batchMode: BatchMode.Off,
        grouping: Grouping.Project,
        historyWindow: 10,
        ...overrides,
    };
}

function makeCreator(runInfo: ReporterTestRunInfo): TestableCreator {
    const creator = new TestableCreator();
    (creator as any).runInfoLoader = { load: vi.fn().mockResolvedValue(runInfo) };
    return creator;
}

// Selector contents don't matter for sorting
const TITLE_PATH = ['test a'];

// Helper: single-test run with project grouping.
// Resulting testId: '[chrome] a.spec.ts > test a'
const SINGLE_TEST_RUN: ReporterTestRunInfo['testRun'] = {
    'a.spec.ts': {
        '1:1': {
            'test a': {
                timeout: 5000,
                projects: ['chrome'],
                annotations: [],
                children: undefined,
                titlePath: TITLE_PATH,
            },
        },
    },
};

describe('BaseTestRunCreator sort order', () => {
    it('sorts tests by EMA descending (highest ema = order 1)', async () => {
        const runInfo = makeRunInfo({
            'a.spec.ts': {
                '1:1': {
                    'test a': {
                        timeout: 5000,
                        projects: ['chrome'],
                        annotations: [],
                        children: undefined,
                        titlePath: TITLE_PATH,
                    },
                },
            },
            'b.spec.ts': {
                '1:1': {
                    'test b': {
                        timeout: 5000,
                        projects: ['chrome'],
                        annotations: [],
                        children: undefined,
                        titlePath: TITLE_PATH,
                    },
                },
            },
            'c.spec.ts': {
                '1:1': {
                    'test c': {
                        timeout: 5000,
                        projects: ['chrome'],
                        annotations: [],
                        children: undefined,
                        titlePath: TITLE_PATH,
                    },
                },
            },
        });
        const creator = makeCreator(runInfo);
        creator.testInfoMap.set('[chrome] a.spec.ts > test a', { ema: 100, fails: 0 });
        creator.testInfoMap.set('[chrome] b.spec.ts > test b', { ema: 300, fails: 0 });
        creator.testInfoMap.set('[chrome] c.spec.ts > test c', { ema: 200, fails: 0 });

        await creator.create({ runId: 'r', args: [], options: makeOptions() });

        expect(creator.savedTests[0].testId).toBe('[chrome] b.spec.ts > test b'); // 300
        expect(creator.savedTests[1].testId).toBe('[chrome] c.spec.ts > test c'); // 200
        expect(creator.savedTests[2].testId).toBe('[chrome] a.spec.ts > test a'); // 100
    });

    it('failure adjustment boosts sort value: ema=100, fails=5, window=10 → adjusted=150 > ema=130', async () => {
        const runInfo = makeRunInfo({
            'a.spec.ts': {
                '1:1': {
                    'test a': {
                        timeout: 5000,
                        projects: ['chrome'],
                        annotations: [],
                        children: undefined,
                        titlePath: TITLE_PATH,
                    },
                },
            },
            'b.spec.ts': {
                '1:1': {
                    'test b': {
                        timeout: 5000,
                        projects: ['chrome'],
                        annotations: [],
                        children: undefined,
                        titlePath: TITLE_PATH,
                    },
                },
            },
        });
        const creator = makeCreator(runInfo);
        // A: ema=100, fails=5, window=10 → adjusted = 100 * (5/10 + 1) = 150
        creator.testInfoMap.set('[chrome] a.spec.ts > test a', { ema: 100, fails: 5 });
        // B: ema=130, fails=0 → value = 130
        creator.testInfoMap.set('[chrome] b.spec.ts > test b', { ema: 130, fails: 0 });

        await creator.create({ runId: 'r', args: [], options: makeOptions() });

        expect(creator.savedTests[0].testId).toBe('[chrome] a.spec.ts > test a'); // 150 > 130
    });

    it('order field is 1-indexed and ascending in result array', async () => {
        const runInfo = makeRunInfo({
            'a.spec.ts': {
                '1:1': {
                    test: {
                        timeout: 5000,
                        projects: ['chrome'],
                        annotations: [],
                        children: undefined,
                        titlePath: TITLE_PATH,
                    },
                },
            },
            'b.spec.ts': {
                '1:1': {
                    test: {
                        timeout: 5000,
                        projects: ['chrome'],
                        annotations: [],
                        children: undefined,
                        titlePath: TITLE_PATH,
                    },
                },
            },
        });
        const creator = makeCreator(runInfo);
        creator.testInfoMap.set('[chrome] a.spec.ts > test', { ema: 200, fails: 0 });
        creator.testInfoMap.set('[chrome] b.spec.ts > test', { ema: 100, fails: 0 });

        await creator.create({ runId: 'r', args: [], options: makeOptions() });

        expect(creator.savedTests[0].order).toBe(1);
        expect(creator.savedTests[1].order).toBe(2);
    });
});

type EstimateEntry = { file: string; title: string; timeout?: number; project?: string; children?: string[] };

/** Creates a run with project grouping and returns each test's sort value by its `[project] file > title` ID. */
async function getEstimates(entries: EstimateEntry[], history: Record<string, number>) {
    const testRun: ReporterTestRunInfo['testRun'] = {};
    entries.forEach(({ file, title, timeout = 5000, project = 'chrome', children }, index) => {
        testRun[file] ??= {};
        testRun[file][`${index + 1}:1`] = {
            [title]: { timeout, projects: [project], annotations: [], children, titlePath: [title] },
        };
    });
    const creator = makeCreator(makeRunInfo(testRun));
    for (const [testId, ema] of Object.entries(history)) creator.testInfoMap.set(testId, { ema, fails: 0 });
    await creator.create({ runId: 'r', args: [], options: makeOptions() });
    return Object.fromEntries(creator.savedTests.map((test) => [test.testId, test.ema]));
}

describe('BaseTestRunCreator estimates for tests with no history', () => {
    it('uses the timeout when no test has history', async () => {
        const estimates = await getEstimates([{ file: 'a.spec.ts', title: 'new', timeout: 7000 }], {});
        expect(estimates['[chrome] a.spec.ts > new']).toBe(7000);
    });

    it("uses the median of the file's known tests", async () => {
        const estimates = await getEstimates(
            [
                { file: 'a.spec.ts', title: 'one' },
                { file: 'a.spec.ts', title: 'two' },
                { file: 'a.spec.ts', title: 'three' },
                { file: 'a.spec.ts', title: 'new' },
                { file: 'b.spec.ts', title: 'other' },
            ],
            {
                '[chrome] a.spec.ts > one': 100,
                '[chrome] a.spec.ts > two': 200,
                '[chrome] a.spec.ts > three': 600,
                '[chrome] b.spec.ts > other': 4000,
            },
        );
        expect(estimates['[chrome] a.spec.ts > new']).toBe(200);
    });

    it("falls back to the median of the project's known tests", async () => {
        const estimates = await getEstimates(
            [
                { file: 'a.spec.ts', title: 'one' },
                { file: 'b.spec.ts', title: 'two' },
                { file: 'c.spec.ts', title: 'other project', project: 'firefox' },
                { file: 'd.spec.ts', title: 'new' },
            ],
            {
                '[chrome] a.spec.ts > one': 100,
                '[chrome] b.spec.ts > two': 300,
                '[firefox] c.spec.ts > other project': 4000,
            },
        );
        expect(estimates['[chrome] d.spec.ts > new']).toBe(200);
    });

    it('never estimates more than the timeout', async () => {
        const estimates = await getEstimates(
            [
                { file: 'a.spec.ts', title: 'known' },
                { file: 'a.spec.ts', title: 'new', timeout: 1000 },
            ],
            { '[chrome] a.spec.ts > known': 4000 },
        );
        expect(estimates['[chrome] a.spec.ts > new']).toBe(1000);
    });

    it('multiplies the median by the number of tests in a new serial group', async () => {
        const estimates = await getEstimates(
            [
                { file: 'a.spec.ts', title: 'known' },
                { file: 'a.spec.ts', title: 'group', children: ['one', 'two', 'three'] },
            ],
            { '[chrome] a.spec.ts > known': 100 },
        );
        expect(estimates['[chrome] a.spec.ts > group']).toBe(300);
    });

    it('leaves known serial groups out of the medians', async () => {
        const estimates = await getEstimates(
            [
                { file: 'a.spec.ts', title: 'known' },
                { file: 'a.spec.ts', title: 'group', children: ['one', 'two'] },
                { file: 'a.spec.ts', title: 'new' },
            ],
            { '[chrome] a.spec.ts > known': 100, '[chrome] a.spec.ts > group': 4000 },
        );
        expect(estimates['[chrome] a.spec.ts > new']).toBe(100);
    });
});

describe('BaseTestRunCreator duplicate ID validation', () => {
    it('throws when two tests produce the same testId', async () => {
        const ID_TYPE = '@playwright-orchestrator/id';
        const runInfo = makeRunInfo({
            'a.spec.ts': {
                '1:1': {
                    test: {
                        timeout: 5000,
                        projects: ['chrome'],
                        annotations: [{ type: ID_TYPE, description: 'dup' }],
                        children: undefined,
                        titlePath: TITLE_PATH,
                    },
                },
            },
            'b.spec.ts': {
                '2:1': {
                    test: {
                        timeout: 5000,
                        projects: ['chrome'],
                        annotations: [{ type: ID_TYPE, description: 'dup' }],
                        children: undefined,
                        titlePath: TITLE_PATH,
                    },
                },
            },
        });
        const creator = makeCreator(runInfo);

        await expect(creator.create({ runId: 'r', args: [], options: makeOptions() })).rejects.toThrow('a.spec.ts:1:1');
    });
});

describe('BaseTestRunCreator grouping modes', () => {
    const RUN: ReporterTestRunInfo['testRun'] = {
        'a.spec.ts': {
            '1:1': {
                'test a': {
                    timeout: 5000,
                    projects: ['chrome', 'firefox'],
                    annotations: [],
                    children: undefined,
                    titlePath: TITLE_PATH,
                },
            },
        },
    };

    it('grouping=test: single TestItem with both projects merged', async () => {
        const creator = makeCreator(makeRunInfo(RUN));
        await creator.create({ runId: 'r', args: [], options: makeOptions({ grouping: Grouping.Test }) });

        expect(creator.savedTests).toHaveLength(1);
        expect(creator.savedTests[0].meta.projects).toEqual(['chrome', 'firefox']);
        expect(creator.savedTests[0].testId).toBe('a.spec.ts > test a'); // no project prefix
    });

    it('grouping=project: one TestItem per project', async () => {
        const creator = makeCreator(makeRunInfo(RUN));
        await creator.create({ runId: 'r', args: [], options: makeOptions({ grouping: Grouping.Project }) });

        expect(creator.savedTests).toHaveLength(2);
        const ids = creator.savedTests.map((t) => t.testId).sort();
        expect(ids).toEqual(['[chrome] a.spec.ts > test a', '[firefox] a.spec.ts > test a']);
    });
});

describe('BaseTestRunCreator infrastructure project filtering', () => {
    const projects: Project[] = [
        { name: 'setup', use: {}, repeatEach: 1, dependencies: [], teardown: undefined },
        { name: 'teardown', use: {}, repeatEach: 1, dependencies: [], teardown: undefined },
        { name: 'chromium', use: {}, repeatEach: 1, dependencies: ['setup'], teardown: 'teardown' },
    ];

    it('filters out tests from dependency/teardown projects', async () => {
        const runInfo = makeRunInfo(
            {
                'setup.spec.ts': {
                    '1:1': {
                        setup: {
                            timeout: 5000,
                            projects: ['setup'],
                            annotations: [],
                            children: undefined,
                            titlePath: TITLE_PATH,
                        },
                    },
                },
                'teardown.spec.ts': {
                    '1:1': {
                        teardown: {
                            timeout: 5000,
                            projects: ['teardown'],
                            annotations: [],
                            children: undefined,
                            titlePath: TITLE_PATH,
                        },
                    },
                },
                'a.spec.ts': {
                    '1:1': {
                        'test a': {
                            timeout: 5000,
                            projects: ['chromium'],
                            annotations: [],
                            children: undefined,
                            titlePath: TITLE_PATH,
                        },
                    },
                },
            },
            projects,
        );
        const creator = makeCreator(runInfo);
        await creator.create({ runId: 'r', args: [], options: makeOptions() });

        expect(creator.savedTests).toHaveLength(1);
        expect(creator.savedTests[0].testId).toBe('[chromium] a.spec.ts > test a');
    });

    it('strips infrastructure projects from mixed-project tests', async () => {
        const runInfo = makeRunInfo(
            {
                'a.spec.ts': {
                    '1:1': {
                        'test a': {
                            timeout: 5000,
                            projects: ['setup', 'chromium'],
                            annotations: [],
                            children: undefined,
                            titlePath: TITLE_PATH,
                        },
                    },
                },
            },
            projects,
        );
        const creator = makeCreator(runInfo);
        await creator.create({ runId: 'r', args: [], options: makeOptions() });

        expect(creator.savedTests).toHaveLength(1);
        expect(creator.savedTests[0].meta.projects).toEqual(['chromium']);
    });

    it('keeps all tests when no dependencies are configured', async () => {
        const noDeps: Project[] = [{ name: 'chromium', use: {}, repeatEach: 1, dependencies: [], teardown: undefined }];
        const runInfo = makeRunInfo(
            {
                'a.spec.ts': {
                    '1:1': {
                        'test a': {
                            timeout: 5000,
                            projects: ['chromium'],
                            annotations: [],
                            children: undefined,
                            titlePath: TITLE_PATH,
                        },
                    },
                },
            },
            noDeps,
        );
        const creator = makeCreator(runInfo);
        await creator.create({ runId: 'r', args: [], options: makeOptions() });

        expect(creator.savedTests).toHaveLength(1);
    });
});

describe('BaseTestRunCreator cleanArgs', () => {
    async function getArgs(args: string[]): Promise<string[]> {
        const creator = makeCreator(makeRunInfo(SINGLE_TEST_RUN));
        await creator.create({ runId: 'r', args, options: makeOptions() });
        return creator.savedRun!.config.args;
    }

    it('strips leading positional args before first -- flag', async () => {
        expect(await getArgs(['run', 'file', '--workers', '4'])).toEqual(['--workers', '4']);
    });

    it('returns full args when already starting with a -- flag', async () => {
        expect(await getArgs(['--workers', '4'])).toEqual(['--workers', '4']);
    });

    it('returns empty array when no -- flags present', async () => {
        expect(await getArgs(['run', 'file'])).toEqual([]);
    });
});
