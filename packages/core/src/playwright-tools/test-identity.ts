import type { TestDetailsAnnotation } from '@playwright/test';
import type { Suite, TestCase } from '@playwright/test/reporter';

interface SuiteInternal extends Suite {
    _parallelMode?: 'none' | 'default' | 'serial' | 'parallel';
}

export function isSuiteSerial(suite: Suite): boolean {
    return (suite as SuiteInternal)._parallelMode === 'serial';
}

/** What `create` stores a test as: its outermost serial suite, or the test itself */
export function getRecordedEntry(test: TestCase): TestCase | Suite {
    let entry: TestCase | Suite = test;
    for (let suite: Suite | undefined = test.parent; suite; suite = suite.parent) {
        if ((suite.type === 'file' || suite.type === 'describe') && isSuiteSerial(suite)) entry = suite;
    }
    return entry;
}

export function getEntryAnnotations(entry: TestCase | Suite): TestDetailsAnnotation[] {
    const annotations = entry.type === 'test' ? entry.annotations : (entry.allTests()[0]?.annotations ?? []);
    return annotations.map(({ type, description }) => ({ type, description }));
}

/** Describe titles followed by the entry's title, without the root, project and file */
export function getTitlePath(entry: TestCase | Suite): string[] {
    return entry.titlePath().slice(3);
}
