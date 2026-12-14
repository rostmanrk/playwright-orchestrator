import { describe, it, expect } from 'vitest';
import { TestRunCreator } from '../../packages/core/src/adapters/test-run-creator.js';
import type { TestRunStore } from '../../packages/core/src/adapters/test-run-store.js';
import type { TestItem, TestSortItem, TestRun, BaseOptions } from '../../packages/core/src/types/adapters.js';
import { Grouping, BatchMode } from '../../packages/core/src/types/adapters.js';
import type { Project, ReporterTestRun } from '../../packages/core/src/types/test-info.js';
import { makeProject } from '../utils/factories.js';

class InMemoryTestRunStore implements TestRunStore {
    readonly testHistories = new Map<string, TestSortItem>();
    savedTests: TestItem[] = [];
    savedRun?: TestRun;

    loadTestHistories(): Promise<Map<string, TestSortItem>> {
        return Promise.resolve(this.testHistories);
    }

    saveRun(_runId: string, run: TestRun, tests: TestItem[]): Promise<void> {
        this.savedTests = tests;
        this.savedRun = run;
        return Promise.resolve();
    }
}

type ReporterTestDetails = ReporterTestRun[string][string][string];

type TestRunEntry = {
    file: string;
    title: string;
    /** Defaults to `{index + 1}:1` */
    position?: string;
    timeout?: number;
    projects?: string[];
    annotations?: ReporterTestDetails['annotations'];
    children?: string[];
};

/** Builds a reporter test run from a flat list of tests; titlePath is `[title]`, since it doesn't affect sorting */
function makeTestRun(entries: TestRunEntry[]): ReporterTestRun {
    const testRun: ReporterTestRun = {};
    entries.forEach(
        ({ file, title, position, timeout = 5000, projects = ['chrome'], annotations = [], children }, index) => {
            position ??= `${index + 1}:1`;
            testRun[file] ??= {};
            testRun[file][position] ??= {};
            testRun[file][position][title] = { timeout, projects, annotations, children, titlePath: [title] };
        },
    );
    return testRun;
}

function makeOptions(overrides: Partial<BaseOptions> = {}): BaseOptions {
    return {
        batchMode: BatchMode.Off,
        grouping: Grouping.Project,
        historyWindow: 10,
        ...overrides,
    };
}

type CreateRunParams = {
    projects?: Project[];
    args?: string[];
    options?: Partial<BaseOptions>;
    /** Known tests' history by test ID */
    testInfos?: Record<string, TestSortItem>;
};

/** Creates a run from `entries` and returns the store holding the saved run and tests */
async function createRun(
    entries: TestRunEntry[],
    { projects = [], args = [], options = {}, testInfos = {} }: CreateRunParams = {},
): Promise<InMemoryTestRunStore> {
    const store = new InMemoryTestRunStore();
    for (const [testId, testInfo] of Object.entries(testInfos)) store.testHistories.set(testId, testInfo);
    const runInfo = { testRun: makeTestRun(entries), config: { workers: 1, projects } };
    const creator = new TestRunCreator({ load: () => Promise.resolve(runInfo) }, store);
    await creator.create({ runId: 'r', args, options: makeOptions(options) });
    return store;
}

const savedTestIds = (store: InMemoryTestRunStore) => store.savedTests.map((test) => test.testId);

describe('TestRunCreator sort order', () => {
    it('sorts tests by EMA descending (highest ema = order 1)', async () => {
        const store = await createRun(
            [
                { file: 'a.spec.ts', title: 'test a' },
                { file: 'b.spec.ts', title: 'test b' },
                { file: 'c.spec.ts', title: 'test c' },
            ],
            {
                testInfos: {
                    '[chrome] a.spec.ts > test a': { ema: 100, fails: 0 },
                    '[chrome] b.spec.ts > test b': { ema: 300, fails: 0 },
                    '[chrome] c.spec.ts > test c': { ema: 200, fails: 0 },
                },
            },
        );

        expect(savedTestIds(store)).toEqual([
            '[chrome] b.spec.ts > test b', // 300
            '[chrome] c.spec.ts > test c', // 200
            '[chrome] a.spec.ts > test a', // 100
        ]);
    });

    it('failure adjustment boosts sort value: ema=100, fails=5, window=10 → adjusted=150 > ema=130', async () => {
        const store = await createRun(
            [
                { file: 'a.spec.ts', title: 'test a' },
                { file: 'b.spec.ts', title: 'test b' },
            ],
            {
                testInfos: {
                    // A: ema=100, fails=5, window=10 → adjusted = 100 * (5/10 + 1) = 150
                    '[chrome] a.spec.ts > test a': { ema: 100, fails: 5 },
                    // B: ema=130, fails=0 → value = 130
                    '[chrome] b.spec.ts > test b': { ema: 130, fails: 0 },
                },
            },
        );

        expect(store.savedTests[0].testId).toBe('[chrome] a.spec.ts > test a'); // 150 > 130
    });

    it('order field is 1-indexed and ascending in result array', async () => {
        const store = await createRun(
            [
                { file: 'a.spec.ts', title: 'test' },
                { file: 'b.spec.ts', title: 'test' },
            ],
            {
                testInfos: {
                    '[chrome] a.spec.ts > test': { ema: 200, fails: 0 },
                    '[chrome] b.spec.ts > test': { ema: 100, fails: 0 },
                },
            },
        );

        expect(store.savedTests.map((test) => test.order)).toEqual([1, 2]);
    });

    it('keeps tests with the same sort value in the order Playwright listed them', async () => {
        const store = await createRun(
            [
                { file: 'a.spec.ts', title: 'first' },
                { file: 'a.spec.ts', title: 'second' },
                { file: 'a.spec.ts', title: 'third' },
            ],
            {
                testInfos: {
                    '[chrome] a.spec.ts > first': { ema: 100, fails: 0 },
                    '[chrome] a.spec.ts > second': { ema: 100, fails: 0 },
                    '[chrome] a.spec.ts > third': { ema: 100, fails: 0 },
                },
            },
        );

        expect(store.savedTests.map((test) => [test.testId, test.order])).toEqual([
            ['[chrome] a.spec.ts > first', 1],
            ['[chrome] a.spec.ts > second', 2],
            ['[chrome] a.spec.ts > third', 3],
        ]);
    });
});

/** Creates a run with project grouping and returns each test's sort value by its `[project] file > title` ID. */
async function getEstimates(entries: TestRunEntry[], history: Record<string, number>) {
    const testInfos = Object.fromEntries(Object.entries(history).map(([testId, ema]) => [testId, { ema, fails: 0 }]));
    const store = await createRun(entries, { testInfos });
    return Object.fromEntries(store.savedTests.map((test) => [test.testId, test.ema]));
}

describe('TestRunCreator estimates for tests with no history', () => {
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
                { file: 'c.spec.ts', title: 'other project', projects: ['firefox'] },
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

describe('TestRunCreator duplicate ID validation', () => {
    it('throws when two tests produce the same testId', async () => {
        const annotations = [{ type: '@playwright-orchestrator/id', description: 'dup' }];

        await expect(
            createRun([
                { file: 'a.spec.ts', title: 'test', position: '1:1', annotations },
                { file: 'b.spec.ts', title: 'test', position: '2:1', annotations },
            ]),
        ).rejects.toThrow('a.spec.ts:1:1');
    });
});

describe('TestRunCreator grouping modes', () => {
    const entries: TestRunEntry[] = [{ file: 'a.spec.ts', title: 'test a', projects: ['chrome', 'firefox'] }];

    it('grouping=test: single TestItem with both projects merged', async () => {
        const store = await createRun(entries, { options: { grouping: Grouping.Test } });

        expect(store.savedTests).toHaveLength(1);
        expect(store.savedTests[0].meta.projects).toEqual(['chrome', 'firefox']);
        expect(store.savedTests[0].testId).toBe('a.spec.ts > test a'); // no project prefix
    });

    it('grouping=project: one TestItem per project', async () => {
        const store = await createRun(entries, { options: { grouping: Grouping.Project } });

        expect(savedTestIds(store).sort()).toEqual(['[chrome] a.spec.ts > test a', '[firefox] a.spec.ts > test a']);
    });
});

describe('TestRunCreator infrastructure project filtering', () => {
    const projects: Project[] = [
        makeProject('setup'),
        makeProject('teardown'),
        makeProject('chromium', { dependencies: ['setup'], teardown: 'teardown' }),
    ];

    it('filters out tests from dependency/teardown projects', async () => {
        const store = await createRun(
            [
                { file: 'setup.spec.ts', title: 'setup', projects: ['setup'] },
                { file: 'teardown.spec.ts', title: 'teardown', projects: ['teardown'] },
                { file: 'a.spec.ts', title: 'test a', projects: ['chromium'] },
            ],
            { projects },
        );

        expect(savedTestIds(store)).toEqual(['[chromium] a.spec.ts > test a']);
    });

    it('strips infrastructure projects from mixed-project tests', async () => {
        const store = await createRun([{ file: 'a.spec.ts', title: 'test a', projects: ['setup', 'chromium'] }], {
            projects,
        });

        expect(store.savedTests).toHaveLength(1);
        expect(store.savedTests[0].meta.projects).toEqual(['chromium']);
    });

    it('keeps all tests when no dependencies are configured', async () => {
        const store = await createRun([{ file: 'a.spec.ts', title: 'test a', projects: ['chromium'] }], {
            projects: [makeProject('chromium')],
        });

        expect(store.savedTests).toHaveLength(1);
    });
});

describe('TestRunCreator cleanArgs', () => {
    async function getArgs(args: string[]): Promise<string[]> {
        const store = await createRun([{ file: 'a.spec.ts', title: 'test a' }], { args });
        return store.savedRun!.config.args;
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
