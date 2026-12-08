import { describe, it, expect } from 'vitest';
import { BatchOutcome } from '../../packages/core/src/runner/batch-outcome.js';
import type { TestItem } from '../../packages/core/src/types/adapters.js';
import { TestStatus } from '../../packages/core/src/types/test-info.js';
import { type EventOptions, makeEvent, makeProject, makeTestItem } from '../utils/factories.js';

function makeOutcome(tests: TestItem[], { repeatEach = 1, projects = ['chrome'] } = {}) {
    return new BatchOutcome(
        tests,
        projects.map((name) => makeProject(name, { repeatEach })),
    );
}

/** Sends a begin + end pair for one Playwright test result and returns what `end` returned */
function report(outcome: BatchOutcome, options: Omit<EventOptions, 'type'>) {
    outcome.begin(makeEvent({ ...options, type: 'begin' }));
    return outcome.end(makeEvent({ ...options, type: 'end' }));
}

function outcomeOf(outcome: BatchOutcome, testId: string) {
    return outcome.finish().find(({ test }) => test.testId === testId)!;
}

describe('BatchOutcome — setup', () => {
    it('throws when a test names a project the run config does not have', () => {
        const test = makeTestItem('foo', { meta: { projects: ['firefox'] } });

        expect(() => makeOutcome([test])).toThrow('Test foo names project firefox');
    });
});

describe('BatchOutcome — events', () => {
    it('ignores events of a test outside the batch', () => {
        const outcome = makeOutcome([makeTestItem('foo')]);

        expect(outcome.begin(makeEvent({ testId: 'other', type: 'begin' }))).toBeUndefined();
        expect(outcome.end(makeEvent({ testId: 'other' }))).toBeUndefined();
    });

    it('gives each repeat run its own child', () => {
        const outcome = makeOutcome([makeTestItem('foo')], { repeatEach: 2 });

        const first = report(outcome, { testId: 'foo', repeatEachIndex: 0 });
        const second = report(outcome, { testId: 'foo', repeatEachIndex: 1 });

        expect(first!.childId).not.toBe(second!.childId);
        expect(outcomeOf(outcome, 'foo').childIds).toEqual([first!.childId, second!.childId]);
    });

    it('gives the same child to every retry of a test', () => {
        const outcome = makeOutcome([makeTestItem('foo')]);

        const first = report(outcome, { testId: 'foo', retries: 1, ok: false });
        const retry = report(outcome, { testId: 'foo', retry: 1, retries: 1 });

        expect(retry!.childId).toBe(first!.childId);
    });

    it('settles a child only on its last attempt', () => {
        const outcome = makeOutcome([makeTestItem('foo')]);

        const failedAttempt = report(outcome, { testId: 'foo', retries: 1, ok: false });
        const lastAttempt = report(outcome, { testId: 'foo', retry: 1, retries: 1, ok: false });

        expect(failedAttempt!.settled).toBeUndefined();
        expect(lastAttempt!.settled).toEqual({ ok: false });
    });

    it('settles a child as soon as an attempt passes', () => {
        const outcome = makeOutcome([makeTestItem('foo')]);

        expect(report(outcome, { testId: 'foo', retries: 2 })!.settled).toEqual({ ok: true });
    });
});

describe('BatchOutcome — unreported tests', () => {
    it('fails a test that never reported, using its scheduled ema as duration', () => {
        const outcome = makeOutcome([makeTestItem('crashed', { ema: 1234 })]);

        expect(outcomeOf(outcome, 'crashed')).toMatchObject({
            status: TestStatus.Failed,
            duration: 1234,
            unreported: true,
            childIds: [],
        });
    });

    it('fails a partially reported test even if its reported runs passed', () => {
        const outcome = makeOutcome([makeTestItem('partial')], { repeatEach: 2 });

        // Only repeat 0 of 2 reports before Playwright exits
        report(outcome, { testId: 'partial', repeatEachIndex: 0 });

        expect(outcomeOf(outcome, 'partial')).toMatchObject({
            status: TestStatus.Failed,
            duration: 100,
            unreported: true,
        });
    });

    it('passes a fully reported test', () => {
        const outcome = makeOutcome([makeTestItem('done')]);

        report(outcome, { testId: 'done' });

        expect(outcomeOf(outcome, 'done')).toMatchObject({
            status: TestStatus.Passed,
            duration: 100,
            unreported: false,
        });
    });
});

describe('BatchOutcome — status', () => {
    function makeSerialGroup() {
        return makeTestItem('#serial', { meta: { children: ['first', 'second'] } });
    }

    it('fails a test that failed in one project even if another project reported last and passed', () => {
        const test = makeTestItem('multi', { meta: { projects: ['chrome', 'firefox'] } });
        const outcome = makeOutcome([test], { projects: ['chrome', 'firefox'] });

        report(outcome, { testId: 'multi', ok: false, project: 'firefox' });
        report(outcome, { testId: 'multi', ok: true, project: 'chrome' });

        expect(outcomeOf(outcome, 'multi').status).toBe(TestStatus.Failed);
    });

    it('fails a serial group whose remaining tests were skipped after a failure', () => {
        const outcome = makeOutcome([makeSerialGroup()]);

        // Playwright reports the tests skipped after a serial failure with ok() === true
        report(outcome, { testId: '#serial', title: 'first', ok: false });
        report(outcome, { testId: '#serial', title: 'second', ok: true, status: 'skipped' });

        expect(outcomeOf(outcome, '#serial').status).toBe(TestStatus.Failed);
    });

    it('passes a serial group whose retry passed, summing every attempt as duration', () => {
        const outcome = makeOutcome([makeSerialGroup()]);

        report(outcome, { testId: '#serial', title: 'first', retries: 1, ok: false });
        report(outcome, { testId: '#serial', title: 'second', retries: 1, ok: true, status: 'skipped' });
        report(outcome, { testId: '#serial', title: 'first', retry: 1, retries: 1, ok: true });
        report(outcome, { testId: '#serial', title: 'second', retry: 1, retries: 1, ok: true });

        expect(outcomeOf(outcome, '#serial')).toMatchObject({ status: TestStatus.Passed, duration: 400 });
    });

    it('passes a test when at least one repeat passed', () => {
        const outcome = makeOutcome([makeTestItem('flaky')], { repeatEach: 2 });

        report(outcome, { testId: 'flaky', repeatEachIndex: 0, ok: false });
        report(outcome, { testId: 'flaky', repeatEachIndex: 1, ok: true });

        expect(outcomeOf(outcome, 'flaky').status).toBe(TestStatus.Passed);
    });
});

describe('BatchOutcome — serial children with the same title', () => {
    const flowId = '[chrome] tests/foo.spec.ts > flow';
    const stepId = '[chrome] tests/foo.spec.ts > step';

    it('passes a serial group whose two children with the same title both passed', () => {
        // A serial describe with two nested describes, each with a test called "step"
        const outcome = makeOutcome([makeTestItem(flowId, { meta: { children: ['step', 'step'] } })]);

        report(outcome, { testId: flowId, title: 'step', titlePath: ['flow', 'login', 'step'] });
        report(outcome, { testId: flowId, title: 'step', titlePath: ['flow', 'logout', 'step'] });

        expect(outcomeOf(outcome, flowId)).toMatchObject({ status: TestStatus.Passed, unreported: false });
    });

    it('passes a serial group whose children have title paths that join to the same text', () => {
        const outcome = makeOutcome([makeTestItem(flowId, { meta: { children: ['c', 'b > c'] } })]);

        report(outcome, { testId: flowId, title: 'c', titlePath: ['flow', 'a > b', 'c'] });
        report(outcome, { testId: flowId, title: 'b > c', titlePath: ['flow', 'a', 'b > c'] });

        expect(outcomeOf(outcome, flowId)).toMatchObject({ status: TestStatus.Passed, unreported: false });
    });

    it('gives a child to each of two tests with the same title in different files', () => {
        const first = makeTestItem('a.spec.ts > step', { meta: { file: 'a.spec.ts' } });
        const second = makeTestItem('b.spec.ts > step', { meta: { file: 'b.spec.ts' } });
        const outcome = makeOutcome([first, second]);

        const firstChild = report(outcome, { testId: first.testId, title: 'step', titlePath: ['step'] });
        const secondChild = report(outcome, { testId: second.testId, title: 'step', titlePath: ['step'] });

        expect(firstChild!.test).toBe(first);
        expect(secondChild!.test).toBe(second);
        expect(firstChild!.childId).not.toBe(secondChild!.childId);
    });

    it('keeps the result of a test apart from a serial child with the same title in the same file', () => {
        const group = makeTestItem(flowId, { meta: { children: ['step'] } });
        const single = makeTestItem(stepId);
        const outcome = makeOutcome([group, single]);

        report(outcome, { testId: flowId, title: 'step', titlePath: ['flow', 'step'], ok: true });
        report(outcome, { testId: stepId, title: 'step', titlePath: ['step'], ok: false });

        const statuses = Object.fromEntries(outcome.finish().map(({ test, status }) => [test.testId, status]));
        expect(statuses).toEqual({ [group.testId]: TestStatus.Passed, [single.testId]: TestStatus.Failed });
    });
});
