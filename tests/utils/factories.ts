import type { BaseOptions, TestItem, TestRunConfig } from '../../packages/core/src/types/adapters.js';
import { BatchMode, Grouping } from '../../packages/core/src/types/adapters.js';
import type { Project } from '../../packages/core/src/types/test-info.js';

export type TestItemOverrides = Partial<Omit<TestItem, 'meta'>> & { meta?: Partial<TestItem['meta']> };

/** A test in `tests/foo.spec.ts` of the `chrome` project; `meta.titlePath` defaults to `[testId]` */
export function makeTestItem(testId: string, { meta, ...overrides }: TestItemOverrides = {}): TestItem {
    return {
        testId,
        order: 0,
        timeout: 5000,
        ema: 0,
        ...overrides,
        meta: {
            file: 'tests/foo.spec.ts',
            position: '1:1',
            projects: ['chrome'],
            annotations: [],
            titlePath: [testId],
            ...meta,
        },
    };
}

export function makeProject(name: string, overrides: Partial<Project> = {}): Project {
    return { name, use: {}, repeatEach: 1, dependencies: [], ...overrides };
}

export type ConfigOverrides = Partial<Omit<TestRunConfig, 'options'>> & { options?: Partial<BaseOptions> };

/** One worker, no projects, no batching, grouped by project */
export function makeConfig({ options, ...overrides }: ConfigOverrides = {}): TestRunConfig {
    return {
        workers: 1,
        projects: [],
        args: [],
        ...overrides,
        options: { batchMode: BatchMode.Off, grouping: Grouping.Project, historyWindow: 10, ...options },
    };
}
