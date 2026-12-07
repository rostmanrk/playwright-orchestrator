import { randomUUID } from 'node:crypto';
import { Command } from '@commander-js/extra-typings';
import { Container } from 'inversify';
import { SYMBOLS } from '../../../packages/core/src/symbols.js';
import { BatchMode, Grouping } from '../../../packages/core/src/types/adapters.js';
import type {
    BaseOptions,
    TestItem,
    TestRunConfig,
    TestRunContext,
} from '../../../packages/core/src/types/adapters.js';
import type { TestStatus } from '../../../packages/core/src/types/test-info.js';
import type { ReporterTestRun, ReporterTestRunInfo } from '../../../packages/core/src/types/test-info.js';
import type { Adapter } from '../../../packages/core/src/adapters/adapter.js';
import { recordResult } from '../../../packages/core/src/adapters/result-recording.js';
import type { Initializer } from '../../../packages/core/src/adapters/initializer.js';
import type { RunInfoLoader } from '../../../packages/core/src/adapters/run-info-loader.js';
import type { ShardHandler } from '../../../packages/core/src/adapters/shard-handler.js';
import type { TestRunCreator } from '../../../packages/core/src/adapters/test-run-creator.js';
import { makeProject } from '../factories.js';

interface PluginModule {
    register: (container: Container, options: any) => void | Promise<void>;
    createOptions: (command: Command) => void;
}

/** Each adapter's source, as the CLI loads its built package */
const plugins: Record<string, () => Promise<PluginModule>> = {
    file: () => import('../../../packages/file/src/index.js'),
    pg: () => import('../../../packages/pg/src/index.js'),
    mysql: () => import('../../../packages/mysql/src/index.js'),
    mongo: () => import('../../../packages/mongo/src/index.js'),
    'dynamo-db': () => import('../../../packages/dynamo-db/src/index.js'),
    redis: () => import('../../../packages/redis/src/index.js'),
};

interface TestDefinition {
    title: string;
    /** With no history a new test is estimated at its timeout, so this sets its EMA and its place in the queue */
    timeout: number;
    projects?: string[];
}

interface ShardOptions {
    /**
     * 1 makes the shard dead as soon as it has started, as if it was killed. Fake timers cannot do this:
     * some adapters compare `aliveUntil` with the database clock.
     */
    heartbeatTimeout?: number;
}

const HEARTBEAT_INTERVAL = 15_000;
const HEARTBEAT_TIMEOUT = 60_000;
/** Milliseconds a timestamp taken by the database may differ from the host clock */
export const CLOCK_SKEW = 1000;

export const ids = (tests: (TestItem | undefined)[]) => tests.map((test) => test?.testId);
export const sorted = (values: (string | undefined)[]) => [...values].sort();

export type Harness = ReturnType<typeof createHarness>;
export type Shard = Awaited<ReturnType<Harness['openShard']>>;

/** Builds the adapter named by the storage options the way the CLI does, one container per simulated process */
export function createHarness(getStorageOptions: () => string[]) {
    let plugin: PluginModule;
    let pluginOptions: Record<string, unknown>;
    const containers: Container[] = [];

    async function openContainer(
        runId: string,
        shardId: string,
        { heartbeatTimeout = HEARTBEAT_TIMEOUT }: ShardOptions,
    ) {
        const container = new Container();
        containers.push(container);
        await plugin.register(container, { ...pluginOptions });
        container.bind<TestRunContext>(SYMBOLS.RunContext).toConstantValue({
            runId,
            shardId,
            outputFolder: '',
            heartbeatInterval: HEARTBEAT_INTERVAL,
            heartbeatTimeout,
        });
        return container;
    }

    /** Parses the storage options and runs `init` */
    async function initialize() {
        const [name, ...args] = getStorageOptions();
        plugin = await plugins[name]();
        const command = new Command();
        plugin.createOptions(command);
        command.parse(args, { from: 'user' });
        pluginOptions = command.opts();
        const container = await openContainer(randomUUID(), 'init', {});
        await container.get<Initializer>(SYMBOLS.Initializer).initialize();
    }

    /** Closes the connections of every container opened since the last call */
    async function closeContainers() {
        await Promise.all(containers.splice(0).map((container) => container.unbindAllAsync()));
    }

    /** Test definitions with titles unique to one case, so the history of other cases does not change their EMA */
    function defineTests(tests: TestDefinition[]) {
        const file = `contract/${randomUUID()}.spec.ts`;
        const testRun: ReporterTestRun = { [file]: {} };
        tests.forEach(({ title, timeout, projects = ['chrome'] }, index) => {
            testRun[file][`${index + 1}:1`] = {
                [title]: { timeout, projects, annotations: [], titlePath: [title] },
            };
        });
        const projects = [...new Set(tests.flatMap((test) => test.projects ?? ['chrome']))].map((name) =>
            makeProject(name),
        );
        const runInfo: ReporterTestRunInfo = { testRun, config: { workers: 1, projects } };
        return {
            runInfo,
            /** The test ID of a title, when grouped by test */
            id: (title: string) => `${file} > ${title}`,
        };
    }

    async function createRun(runInfo: ReporterTestRunInfo, options: Partial<BaseOptions> = {}): Promise<string> {
        const runId = randomUUID();
        const container = await openContainer(runId, 'create', {});
        const loader: RunInfoLoader = { load: () => Promise.resolve(runInfo) };
        container.bind<RunInfoLoader>(SYMBOLS.RunInfoLoader).toConstantValue(loader);
        await container.get<TestRunCreator>(SYMBOLS.TestRunCreator).create({
            runId,
            args: [],
            options: { batchMode: BatchMode.Off, grouping: Grouping.Test, historyWindow: 10, ...options },
        });
        return runId;
    }

    /** A shard process of a run: the storage seam as `run` sees it */
    async function openShard(runId: string, shardId: string, options: ShardOptions = {}) {
        const container = await openContainer(runId, shardId, options);
        const shardHandler = container.get<ShardHandler>(SYMBOLS.ShardHandler);
        const adapter = container.get<Adapter>(SYMBOLS.Adapter);
        let config: TestRunConfig | undefined;
        const shard = {
            shardHandler,
            adapter,
            async start() {
                config = await shardHandler.startShard();
                return config;
            },
            claim: () => shardHandler.getNextTest(config!),
            async claimAll(): Promise<TestItem[]> {
                const tests: TestItem[] = [];
                for (let test = await shard.claim(); test; test = await shard.claim()) tests.push(test);
                return tests;
            },
            counters: () => shardHandler.getRemainingCounters(config!),
            save(test: TestItem, status: TestStatus, duration: number) {
                if (adapter.recordTestResult) {
                    const item = { status, duration, updated: Date.now() };
                    return adapter.recordTestResult(runId, test, (testHistory) =>
                        recordResult(testHistory, item, config!.options.historyWindow, test),
                    );
                }
                return adapter.updateTestWithResults!(status, {
                    runId,
                    test,
                    testResult: { duration, tests: [] },
                    config: config!,
                });
            },
            finish: () => shardHandler.finishShard(),
        };
        return shard;
    }

    return { initialize, closeContainers, defineTests, createRun, openShard };
}
