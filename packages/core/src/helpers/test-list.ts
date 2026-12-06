import type { TestItem } from '../types/adapters.js';

/** Playwright splits each line on this, so titles containing `>` stay intact */
const SEPARATOR = ' › ';

/** Playwright splits a test-list line on every `›` */
export function canSelectWithTestList(tests: TestItem[]): boolean {
    return tests.every(({ meta: { file, titlePath } }) => ![file, ...titlePath].some((part) => part.includes('›')));
}

export function buildTestList(tests: TestItem[]): string {
    return tests
        .flatMap(({ meta: { projects, file, titlePath } }) =>
            projects.map((project) => [`[${project}]`, file, ...titlePath].join(SEPARATOR)),
        )
        .join('\n');
}
