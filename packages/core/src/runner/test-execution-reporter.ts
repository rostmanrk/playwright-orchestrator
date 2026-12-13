import chalk from 'chalk';
import boxen from 'boxen';
import logUpdate from 'log-update';
import { TestItem } from '../types/adapters.js';
import type { TestReportEvent } from '../types/reporter.js';
import type { Project } from '../types/test-info.js';
import { formatElapsed } from '../reporters/helpers.js';
import { injectable } from 'inversify';
import { childIdOf, entryPassed, type BatchEntryOutcome } from './batch-outcome.js';

const SPINNER = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'];
const IS_TTY = process.stdout.isTTY === true;

interface SubTestState {
    startTime: number;
    endTime?: number;
    ok?: boolean;
    displayName: string;
}

interface GroupState {
    test: TestItem;
    subTests: Map<string, SubTestState>;
    accumulatedMs: number;
    resumedAt: number | null;
    endTime?: number;
    ok?: boolean;
}

interface BatchState {
    name: string;
    startTime: number;
    groups: Map<string, GroupState>; // testId -> state
    repeatEachByProject: Map<string, number>;
}

/** Shows one batch while it runs */
export interface BatchProgress {
    /** Shows an event of one of the batch's tests; ignores other tests */
    event(event: TestReportEvent): void;
    /** Persists the batch. Entries in `outcomes` show their status; children still running show failed. */
    finish(ok: boolean, outcomes: BatchEntryOutcome[]): void;
}

@injectable()
export class TestExecutionReporter {
    private readonly runningBatches = new Set<BatchState>();
    private readonly loadingTasks = new Set<string>();
    private spinnerIndex = 0;
    private spinnerInterval?: NodeJS.Timeout;

    constructor() {
        if (!IS_TTY) return;
        this.spinnerInterval = setInterval(() => {
            this.spinnerIndex = (this.spinnerIndex + 1) % SPINNER.length;
            logUpdate(this.renderLines());
        }, 80);
    }

    startBatch(name: string, tests: TestItem[], projects: Project[]): BatchProgress {
        const batch: BatchState = {
            name,
            startTime: Date.now(),
            groups: new Map(
                tests.map((test) => [test.testId, { test, subTests: new Map(), accumulatedMs: 0, resumedAt: null }]),
            ),
            repeatEachByProject: new Map(projects.map((project) => [project.name, project.repeatEach])),
        };
        this.runningBatches.add(batch);
        if (IS_TTY) logUpdate(this.renderLines());
        return {
            event: (event) => {
                this.showEvent(batch, event);
                if (IS_TTY) logUpdate(this.renderLines());
            },
            finish: (ok, outcomes) => this.finishBatch(batch, ok, outcomes),
        };
    }

    private showEvent(batch: BatchState, event: TestReportEvent) {
        const group = batch.groups.get(event.test.testId);
        if (!group) return;
        const { ok, retries } = event.test;
        if (event.type === 'begin') {
            this.childStarted(group, childIdOf(event), displayName(batch, event, group.test));
        } else if (event.type === 'end' && (ok || retries === event.result.retry)) {
            this.childSettled(group, childIdOf(event), ok);
        }
    }

    /** Adds the child, or renames it when it starts again for a retry */
    private childStarted(group: GroupState, childId: string, displayName: string) {
        const child = group.subTests.get(childId);
        if (child) {
            child.displayName = displayName;
        } else {
            if (this.countRunning(group) === 0) {
                group.resumedAt = Date.now();
            }
            group.subTests.set(childId, { startTime: Date.now(), displayName });
        }
    }

    /** Ignored for a child that already settled */
    private childSettled(group: GroupState, childId: string, ok: boolean) {
        const child = group.subTests.get(childId);
        if (!child || child.endTime !== undefined) return;
        child.endTime = Date.now();
        child.ok = ok;
        if (this.countRunning(group) === 0 && group.resumedAt !== null) {
            group.accumulatedMs += Date.now() - group.resumedAt;
            group.resumedAt = null;
        }
    }

    private finishBatch(batch: BatchState, ok: boolean, outcomes: BatchEntryOutcome[]) {
        if (!this.runningBatches.has(batch)) return;
        for (const group of batch.groups.values()) {
            for (const childId of group.subTests.keys()) {
                this.childSettled(group, childId, false);
            }
        }
        for (const outcome of outcomes) {
            const group = batch.groups.get(outcome.test.testId);
            if (!group) continue;
            group.endTime = Date.now();
            group.ok = entryPassed(outcome);
        }
        this.persistAndRemoveBatch(batch, ok ? chalk.green('✓') : chalk.red('✗'));
    }

    addLoading(message: string, run: Promise<any>) {
        run.then(() => this.finishLoading(message)).catch(() => this.failLoading(message));
        this.loadingTasks.add(message);
        if (IS_TTY) logUpdate(this.renderLines());
    }

    private countRunning(group: GroupState): number {
        let n = 0;
        for (const sub of group.subTests.values()) {
            if (sub.endTime === undefined) n++;
        }
        return n;
    }

    private persistAndRemoveBatch(batch: BatchState, batchIcon: string) {
        const elapsed = formatElapsed(Date.now() - batch.startTime);
        this.runningBatches.delete(batch);
        const lines = [`${batchIcon} ${batch.name} — ${elapsed}`];
        for (const [groupId, group] of batch.groups) {
            const groupIcon = group.ok ? chalk.green('✓') : chalk.red('✗');
            lines.push(`  └─ ${groupIcon} ${groupId} — ${formatElapsed(this.getGroupElapsed(group))}`);
            for (const [, sub] of group.subTests) {
                const subIcon = sub.ok ? chalk.green('✓') : chalk.red('✗');
                const subElapsed = sub.endTime !== undefined ? formatElapsed(sub.endTime - sub.startTime) : '?';
                lines.push(`       └─ ${subIcon} ${sub.displayName} — ${subElapsed}`);
            }
        }
        this.persistLine(lines.join('\n'));
    }

    private getGroupElapsed(group: GroupState): number {
        return group.accumulatedMs + (group.resumedAt !== null ? Date.now() - group.resumedAt : 0);
    }

    private finishLoading(message: string) {
        this.loadingTasks.delete(message);
        this.persistLine(`${chalk.green('✓')} ${message}`);
    }

    private failLoading(message: string) {
        this.loadingTasks.delete(message);
        this.persistLine(`${chalk.red('✗')} ${message}`);
    }

    info(message: string) {
        this.persistLine(`${chalk.blue('info:')} ${message}`);
    }

    warn(message: string) {
        const log = IS_TTY ? this.persistLine.bind(this) : console.warn;
        log(`${chalk.yellow('warning:')} ${message}`);
    }

    error(message: string) {
        const log = IS_TTY ? this.persistLine.bind(this) : console.error;
        log(`${chalk.red('error:')} ${message}`);
    }

    printSummary(outcomes: BatchEntryOutcome[]) {
        const failedTests = outcomes.filter((outcome) => !entryPassed(outcome)).map(({ test }) => test);
        clearInterval(this.spinnerInterval);
        if (IS_TTY) logUpdate.clear();
        const lines = [
            chalk.green(`Succeed: ${outcomes.length - failedTests.length}`),
            chalk.red(`Failed: ${failedTests.length}:`),
            ...failedTests.map((test) => chalk.red(`  - ${test.testId}`)),
        ];
        console.log(
            boxen(lines.join('\n'), {
                title: 'Test shard results',
                titleAlignment: 'left',
                borderColor: 'yellow',
                padding: 1,
            }),
        );
    }

    private persistLine(message: string) {
        if (IS_TTY) {
            logUpdate.clear();
            console.log(message);
            logUpdate(this.renderLines());
        } else {
            console.log(message);
        }
    }

    private renderLines(): string {
        const tick = chalk.yellow(SPINNER[this.spinnerIndex]);
        const lines: string[] = [];

        for (const message of this.loadingTasks) {
            lines.push(`${tick} ${message}`);
        }

        for (const batch of this.runningBatches) {
            const batchElapsed = formatElapsed(Date.now() - batch.startTime);
            lines.push(`${tick} ${batch.name} — ${batchElapsed}`);

            for (const [groupId, group] of batch.groups) {
                const groupElapsed = formatElapsed(this.getGroupElapsed(group));
                if (group.endTime !== undefined) {
                    const groupIcon = group.ok ? chalk.green('✓') : chalk.red('✗');
                    lines.push(`  └─ ${groupIcon} ${groupId} — ${groupElapsed}`);
                } else {
                    lines.push(`  └─ ${tick} ${groupId} — ${groupElapsed}`);
                }
                for (const [, sub] of group.subTests) {
                    if (sub.endTime !== undefined) {
                        const icon = sub.ok ? chalk.green('✓') : chalk.red('✗');
                        lines.push(
                            `       └─ ${icon} ${sub.displayName} — ${formatElapsed(sub.endTime - sub.startTime)}`,
                        );
                    } else {
                        lines.push(
                            `       └─ ${tick} ${sub.displayName} — ${formatElapsed(Date.now() - sub.startTime)}`,
                        );
                    }
                }
            }
        }

        return lines.join('\n');
    }
}

function displayName(batch: BatchState, event: TestReportEvent, test: TestItem): string {
    const {
        test: { titlePath, repeatEachIndex },
        result: { retry },
        project,
    } = event;
    let name = `[${project}] ${test.meta.file} > ${titlePath.join(' > ')}`;
    const repeatEach = batch.repeatEachByProject.get(project) ?? 1;
    if (repeatEach > 1) {
        name += ` (${repeatEachIndex + 1}/${repeatEach})`;
    }
    if (retry > 0) {
        name += ` (retry: ${retry})`;
    }
    return name;
}
