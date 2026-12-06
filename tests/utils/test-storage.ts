import { expect, assert } from 'vitest';
import { spawnAsync } from '../../packages/core/src/helpers/spawn.js';
import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import type { Grouping } from '../../packages/core/src/types/adapters.js';
import type { TestRunReport } from '../../packages/core/src/types/reporter.js';
import { cliVersion } from '../../packages/core/src/commands/version.js';
import { tmpdir } from 'node:os';
import { globalSetupMarkerFile, globalTeardownMarkerFile } from '../../e2e/globalHooks/constants.mts';
import { createRun, playwrightCli, runCli } from './cli.js';

export async function testStorage(storageOptions: string[], reportsFolder: string, grouping: Grouping) {
    // init command
    const init = await runCli(['init', ...storageOptions]);
    expect(init.stdout, `Init command failed. Error: ${init.stderr}`).toBeTruthy();

    // create command
    const runId = await createRun(
        storageOptions,
        '--batch-mode',
        'count',
        '--batch-target',
        '4',
        '-j',
        '25%', // spawns 2 workers later so in total =50%
        '--config',
        'tests-playwright.config.ts',
        '--grouping',
        grouping,
    );

    // run command
    const runArgs = ['run', ...storageOptions, '--run-id', runId, '--output', reportsFolder];
    const shardIds = ['shard1', 'shard2'];
    const globalMarkerFolder = join(tmpdir(), `playwright-orchestrator-test-${runId}`);
    const beforeRun = Date.now();
    const shardResults = await Promise.all(
        shardIds.map((shardId) =>
            runCli([...runArgs, '--shard-id', shardId], {
                env: { ...process.env, MARKER_FOLDER: globalMarkerFolder },
            }),
        ),
    );
    // A shard failed if it exited non-zero or logged an orchestrator error, e.g. a test that never reported
    const failedShards = shardResults.filter(({ code, stderr }) => code !== 0 || /^error:/m.test(stderr));
    if (failedShards.length > 0) {
        assert.fail(`Run command failed. Errors: ${failedShards.map(({ stderr }) => stderr).join('\n')}`);
    }
    const setupMarker = readFileSync(join(globalMarkerFolder, globalSetupMarkerFile), 'utf-8');
    const teardownMarker = readFileSync(join(globalMarkerFolder, globalTeardownMarkerFile), 'utf-8');
    // global setup and teardown + deps should be executed once per shard, so the marker files should contain the number of shards * 2
    expect(setupMarker).toBe((shardIds.length * 2).toString());
    expect(teardownMarker).toBe((shardIds.length * 2).toString());
    const afterRun = Date.now();
    const reporterArgs = [
        playwrightCli,
        'merge-reports',
        reportsFolder,
        '--reporter',
        'tests/utils/test-consistent-reporter.ts',
    ];
    const { stdout: mergeStdOut, stderr: mergeStderr } = await spawnAsync(process.execPath, reporterArgs);

    await expect(mergeStdOut, `Merge reports command failed. Error: ${mergeStderr}`).toMatchFileSnapshot(
        '../__snapshots__/test-run.output.snap',
    );

    const createJsonReport = async () => {
        const { stdout, stderr } = await runCli([
            'create-report',
            ...storageOptions,
            '--reporter',
            'json',
            '--run-id',
            runId,
        ]);
        return { report: JSON.parse(stdout) as TestRunReport, stderr };
    };

    const { report, stderr: reportStderr } = await createJsonReport();
    expect(report.config.version).toBe(cliVersion);
    for (const shardId of shardIds) {
        expect(report.shards).toHaveProperty(shardId);
        const shardInfo = report.shards[shardId];
        expect(shardInfo.started).toBeGreaterThan(beforeRun);
        expect(shardInfo.finished).toBeLessThan(afterRun);
    }

    await expect(
        clearReportForSnapshot(report),
        `Create report command failed. Error: ${reportStderr}`,
    ).toMatchFileSnapshot(`../__snapshots__/test-report-${grouping}.report.snap`);

    // restart command to check if it reruns only failed tests
    await runCli(runArgs);
    const { stdout: mergeStdOut2, stderr: mergeStderr2 } = await spawnAsync(process.execPath, reporterArgs);
    await expect(mergeStdOut2, `Merge reports command failed. Error: ${mergeStderr2}`).toMatchFileSnapshot(
        `../__snapshots__/test-run-repeat-${grouping}.output.snap`,
    );

    // a repeat run must replace the earlier results of re-run tests, not add to them
    const { report: repeatReport, stderr: repeatReportStderr } = await createJsonReport();
    expect(
        repeatReport.tests.map((test) => test.title).sort(),
        `Create report command failed. Error: ${repeatReportStderr}`,
    ).toEqual(report.tests.map((test) => test.title).sort());
}

function clearReportForSnapshot(report: TestRunReport) {
    report.tests.sort((a, b) => a.file.localeCompare(b.file) || a.position.localeCompare(b.position));
    const {
        config: { version, workers, ...config },
        tests,
    } = report;
    return JSON.stringify(
        sortObjectProps({
            config,
            tests: tests
                .map((test) => ({ ...test, duration: 0, averageDuration: 0, lastSuccessfulRunTimestamp: 0, fails: 0 }))
                .sort((a, b) => a.title.localeCompare(b.title)),
        }),
        (key, value) => (key === 'userAgent' ? undefined : value),
        2,
    );
}

function sortObjectProps(obj: Record<string, any>): any {
    if (typeof obj !== 'object' || obj === null) {
        return obj;
    }
    if (Array.isArray(obj)) {
        return obj.map(sortObjectProps);
    }
    return Object.fromEntries(
        Object.entries(obj)
            .map(([key, value]) => [key, sortObjectProps(value)])
            .sort(([keyA], [keyB]) => keyA.localeCompare(keyB)),
    );
}
