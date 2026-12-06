import { describe, it, expect } from 'vitest';
import { getTestId } from '../../packages/core/src/helpers/get-test-id.js';

const customIdAnnotations = [{ type: '@playwright-orchestrator/id', description: 'my-id' }];

describe('getTestId', () => {
    it.each([
        {
            name: 'custom annotation with project',
            input: { project: 'chrome', file: 'foo.spec.ts', title: 'some test', annotations: customIdAnnotations },
            expected: '[chrome] my-id',
        },
        {
            name: 'custom annotation without project',
            input: { file: 'foo.spec.ts', title: 'some test', annotations: customIdAnnotations },
            expected: 'my-id',
        },
        {
            name: 'file-level serial (file === title) with project',
            input: { project: 'chrome', file: 'foo.spec.ts', title: 'foo.spec.ts', annotations: [] },
            expected: '[chrome] foo.spec.ts',
        },
        {
            name: 'file-level serial (file === title) without project',
            input: { file: 'foo.spec.ts', title: 'foo.spec.ts', annotations: [] },
            expected: 'foo.spec.ts',
        },
        {
            name: 'regular test with project',
            input: { project: 'chrome', file: 'foo.spec.ts', title: 'my test', annotations: [] },
            expected: '[chrome] foo.spec.ts > my test',
        },
        {
            name: 'regular test without project',
            input: { file: 'foo.spec.ts', title: 'my test', annotations: [] },
            expected: 'foo.spec.ts > my test',
        },
    ])('$name', ({ input, expected }) => {
        expect(getTestId(input)).toBe(expected);
    });
});
