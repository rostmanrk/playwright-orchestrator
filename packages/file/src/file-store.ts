import { mkdir } from 'node:fs/promises';
import { inject, injectable } from 'inversify';
import type { TestItem, TestRun } from '@playwright-orchestrator/core';
import type { CreateArgs } from './create-args.js';
import { FILE_CONFIG } from './symbols.js';
import { createFileIfMissing, readJson, withLock, writeJson } from './file-utils.js';
import {
    getClaimedRunPath,
    getHistoryRunPath,
    getResultsRunPath,
    getRunConfigPath,
    getRunIdFilePath,
} from './file-paths.js';
import type { ClaimedTests, ResultTestItem, TestHistoryItem } from './types.js';

interface RunFileContents {
    queue: TestItem[];
    config: TestRun;
    results: ResultTestItem[];
    claimed: ClaimedTests;
}

/** A run file with a lock of its own. The claimed file is guarded by the queue lock. */
export type LockedRunFile = 'queue' | 'config' | 'results';

/** The files the locks of `Locked` give access to */
type AccessibleRunFile<Locked extends LockedRunFile> = Locked | ('queue' extends Locked ? 'claimed' : never);

export interface RunFiles<Locked extends LockedRunFile> {
    read<Name extends AccessibleRunFile<Locked>>(name: Name): Promise<RunFileContents[Name]>;
    /** Replaces the file atomically before it resolves */
    write<Name extends AccessibleRunFile<Locked>>(name: Name, contents: RunFileContents[Name]): Promise<void>;
}

/** Test history by test ID, shared by every run */
export type TestHistories = Record<string, TestHistoryItem>;

export interface HistoryFile {
    read(): Promise<TestHistories>;
    /** Replaces the file atomically before it resolves */
    write(histories: TestHistories): Promise<void>;
}

/** docs/decisions/0009 */
const LOCK_ORDER: LockedRunFile[] = ['queue', 'config', 'results'];

type RunFileDefinitions = {
    [Name in keyof RunFileContents]: {
        path: (directory: string, runId: string) => string;
        guardedBy: LockedRunFile;
        whenMissing?: () => RunFileContents[Name];
    };
};

const RUN_FILES: RunFileDefinitions = {
    queue: { path: getRunIdFilePath, guardedBy: 'queue' },
    config: { path: getRunConfigPath, guardedBy: 'config' },
    results: { path: getResultsRunPath, guardedBy: 'results' },
    // A run created before claims were recorded has no claimed file
    claimed: { path: getClaimedRunPath, guardedBy: 'queue', whenMissing: () => ({}) },
};

/** The only access to the file adapter's files: it takes their locks in a fixed order and writes them atomically */
@injectable()
export class FileStore {
    private readonly directory: string;

    constructor(@inject(FILE_CONFIG) { directory }: CreateArgs) {
        this.directory = directory;
    }

    /** Runs `action` holding the locks of `names`, taken in the order queue, config, results whatever order they are given in */
    async withRunFiles<Locked extends LockedRunFile, T>(
        runId: string,
        names: Locked[],
        action: (files: RunFiles<Locked>) => Promise<T>,
    ): Promise<T> {
        const locks = LOCK_ORDER.filter((name) => (names as LockedRunFile[]).includes(name));
        const accessing = <R>(name: keyof RunFileContents, access: () => Promise<R>): Promise<R> => {
            const { guardedBy } = RUN_FILES[name];
            return locks.includes(guardedBy)
                ? access()
                : Promise.reject(new Error(`The ${name} file needs the ${guardedBy} lock`));
        };
        const files: RunFiles<Locked> = {
            read: (name) => accessing(name, () => this.readRunFile(runId, name)),
            write: (name, contents) => accessing(name, () => this.writeRunFile(runId, name, contents)),
        };
        const lockFrom = (index: number): Promise<T> =>
            index === locks.length
                ? action(files)
                : withLock(this.runFilePath(runId, locks[index]), () => lockFrom(index + 1));
        return lockFrom(0);
    }

    /** Runs `action` holding only the history lock. Creates the directory and the history file when missing. */
    async withHistory<T>(action: (history: HistoryFile) => Promise<T>): Promise<T> {
        const file = getHistoryRunPath(this.directory);
        await mkdir(this.directory, { recursive: true });
        await createFileIfMissing(file, '{}');
        return withLock(file, () =>
            action({
                read: () => readJson<TestHistories>(file),
                write: (histories) => writeJson(file, histories),
            }),
        );
    }

    /** Writes the files of a new run, with no locks: no shard knows the run yet */
    async createRun(runId: string, testRun: TestRun, queue: TestItem[]): Promise<void> {
        await this.writeRunFile(runId, 'config', testRun);
        await this.writeRunFile(runId, 'queue', queue);
        await this.writeRunFile(runId, 'results', []);
        await this.writeRunFile(runId, 'claimed', {});
    }

    private runFilePath(runId: string, name: keyof RunFileContents): string {
        return RUN_FILES[name].path(this.directory, runId);
    }

    private readRunFile<Name extends keyof RunFileContents>(runId: string, name: Name): Promise<RunFileContents[Name]> {
        return readJson(this.runFilePath(runId, name), RUN_FILES[name].whenMissing);
    }

    private writeRunFile<Name extends keyof RunFileContents>(
        runId: string,
        name: Name,
        contents: RunFileContents[Name],
    ): Promise<void> {
        return writeJson(this.runFilePath(runId, name), contents);
    }
}
