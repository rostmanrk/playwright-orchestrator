import { inject, injectable } from 'inversify';
import { getTestId } from '../helpers/get-test-id.js';
import type { TestRunCreator } from './test-run-creator.js';
import type {
    SaveTestRunParams,
    TestItem,
    TestSortItem,
    SortTestsOptions,
    BaseOptions,
    TestRun,
} from '../types/adapters.js';
import type { Project, ReporterTestRun } from '../types/test-info.js';
import { RunStatus } from '../types/test-info.js';
import type { RunInfoLoader } from '../adapters/run-info-loader.js';
import { cliVersion } from '../commands/version.js';
import { SYMBOLS } from '../symbols.js';

function median(values: number[]): number | undefined {
    if (values.length === 0) return undefined;
    const sorted = [...values].sort((a, b) => a - b);
    const middle = Math.floor(sorted.length / 2);
    return sorted.length % 2 === 0 ? (sorted[middle - 1] + sorted[middle]) / 2 : sorted[middle];
}

@injectable()
export abstract class BaseTestRunCreator implements TestRunCreator {
    @inject(SYMBOLS.RunInfoLoader)
    private readonly runInfoLoader!: RunInfoLoader;

    get reverseSortOrder(): boolean {
        return false;
    }

    abstract loadTestInfos(tests: TestItem[]): Promise<Map<string, TestSortItem>>;
    abstract saveRunData(runId: string, testRun: TestRun, tests: TestItem[]): Promise<void>;

    async create({ runId, args, options }: SaveTestRunParams): Promise<void> {
        const reporterTestRun = await this.runInfoLoader.load(args);
        let tests = this.transformTestRunToItems(reporterTestRun.testRun, options);
        tests = this.filterInfrastructureProjects(tests, reporterTestRun.config.projects);
        const testInfos = await this.loadTestInfos(tests);
        tests = this.sortTests(tests, testInfos, {
            historyWindow: options.historyWindow,
            reverse: this.reverseSortOrder,
        });
        const config: TestRun = {
            status: RunStatus.Created,
            updated: Date.now(),
            shards: {},
            config: { ...reporterTestRun.config, options, args: this.cleanArgs(args), version: cliVersion },
        };
        await this.saveRunData(runId, config, tests);
    }

    private cleanArgs(args: string[]): string[] {
        let i = 0;
        while (i < args.length && !args[i].startsWith('--')) {
            i++;
        }
        return args.slice(i);
    }
    private transformTestRunToItems(run: ReporterTestRun, options: BaseOptions): TestItem[] {
        const tests = Object.entries(run)
            .flatMap(([file, positions]) =>
                Object.entries(positions).flatMap(([position, titles]) => {
                    const titleEntries = Object.entries(titles);
                    return titleEntries.flatMap(([title, { timeout, projects, annotations, children, titlePath }]) => {
                        const baseItem = {
                            timeout,
                            meta: { children, file, position, annotations, titlePath },
                        };
                        if (options.grouping === 'test') {
                            return {
                                ...baseItem,
                                testId: getTestId({ file, title, annotations }),
                                meta: { ...baseItem.meta, projects },
                            };
                        }
                        return projects.flatMap((project) => ({
                            ...baseItem,
                            testId: getTestId({ project, file, title, annotations }),
                            meta: { ...baseItem.meta, projects: [project] },
                        }));
                    });
                }),
            )
            .map((test) => ({ ...test, order: 0, ema: 0 }));
        this.validateTests(tests);
        return tests;
    }

    private sortTests(
        tests: TestItem[],
        testInfoMap: Map<string, TestSortItem>,
        { historyWindow, reverse }: SortTestsOptions,
    ): TestItem[] {
        const estimateNewTest = this.createNewTestEstimator(tests, testInfoMap);
        const extractValue = (test: TestItem) =>
            this.extractCompareValue(testInfoMap, historyWindow, estimateNewTest, test);
        return tests
            .map((test) => ({ ...test, ema: extractValue(test) }))
            .sort((a, b) => (b.ema - a.ema) * (reverse ? -1 : 1))
            .map((test, i) => ({ ...test, order: reverse ? tests.length - i : i + 1 }));
    }

    /**
     * Estimates a test with no history from known tests: the median of its file, then of its projects, then its
     * timeout. Serial groups are left out of the medians, since their EMA covers all of their tests, and a new serial
     * group is estimated as the median times its number of tests. An estimate never exceeds the timeout.
     */
    private createNewTestEstimator(tests: TestItem[], testInfoMap: Map<string, TestSortItem>) {
        const fileDurations = new Map<string, number[]>();
        const projectDurations = new Map<string, number[]>();
        const addDuration = (durations: Map<string, number[]>, key: string, ema: number) => {
            const values = durations.get(key);
            if (values) values.push(ema);
            else durations.set(key, [ema]);
        };
        for (const test of tests) {
            const ema = testInfoMap.get(test.testId)?.ema;
            if (!ema || test.meta.children) continue;
            addDuration(fileDurations, test.meta.file, ema);
            for (const project of test.meta.projects) addDuration(projectDurations, project, ema);
        }
        const fileMedians = new Map([...fileDurations].map(([file, durations]) => [file, median(durations)]));
        // Keyed by the test's project list, since a test with several projects pools all of them
        const projectMedians = new Map<string, number | undefined>();
        const getProjectMedian = (projects: string[]) => {
            const key = projects.join('\n');
            if (!projectMedians.has(key)) {
                projectMedians.set(key, median(projects.flatMap((project) => projectDurations.get(project) ?? [])));
            }
            return projectMedians.get(key);
        };
        return (test: TestItem): number => {
            const perTest = fileMedians.get(test.meta.file) ?? getProjectMedian(test.meta.projects);
            if (perTest === undefined) return test.timeout;
            return Math.min(perTest * (test.meta.children?.length ?? 1), test.timeout);
        };
    }

    private extractCompareValue(
        testInfoMap: Map<string, TestSortItem>,
        historyWindow: number,
        estimateNewTest: (test: TestItem) => number,
        test: TestItem,
    ): number {
        const testInfo = testInfoMap.get(test.testId);
        let value = testInfo?.ema || estimateNewTest(test);
        const fails = testInfo?.fails ?? 0;
        if (fails > 0) {
            value *= fails / historyWindow + 1;
        }
        return value;
    }

    private filterInfrastructureProjects(tests: TestItem[], projects: Project[]): TestItem[] {
        const infraProjects = new Set<string>();
        for (const project of projects) {
            for (const dep of project.dependencies) {
                infraProjects.add(dep);
            }
            if (project.teardown) {
                infraProjects.add(project.teardown);
            }
        }
        if (infraProjects.size === 0) return tests;

        return tests
            .map((test) => {
                const filtered = test.meta.projects.filter((p) => !infraProjects.has(p));
                if (filtered.length === 0) return null;
                if (filtered.length === test.meta.projects.length) return test;
                return { ...test, meta: { ...test.meta, projects: filtered } };
            })
            .filter((test): test is TestItem => test !== null);
    }

    private validateTests(tests: TestItem[]): void {
        const existingIds = new Map<string, TestItem>();
        for (const test of tests) {
            if (existingIds.has(test.testId)) {
                const existing = existingIds.get(test.testId)!;
                throw new Error(
                    [
                        `Test ${existing.meta.file}:${existing.meta.position} has the same ID as ${test.meta.file}:${test.meta.position}.`,
                        'Please make sure that each test has a unique ID annotation.',
                        'If no ID annotation is provided, the `{file} > {title}` will be taken as ID.',
                        'Or file name in case test is serial at the top level.',
                    ].join('\n'),
                );
            }
            existingIds.set(test.testId, test);
        }
    }
}
