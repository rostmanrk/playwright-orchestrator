import { injectable, inject, injectFromBase } from 'inversify';
import { BaseTestRunCreator, Grouping, RunStatus } from '@playwright-orchestrator/core';
import type { TestItem, TestRun, TestSortItem } from '@playwright-orchestrator/core';
import type { CreateArgs } from './create-args.js';
import { RedisConnection } from './redis-connection.js';
import { redisKeys, type RedisKeys } from './redis-keys.js';
import { SetOptions } from 'redis';
import { REDIS_CONFIG, REDIS_CONNECTION } from './symbols.js';

@injectable()
@injectFromBase({ extendProperties: true, extendConstructorArguments: false })
export class RedisTestRunCreator extends BaseTestRunCreator {
    private readonly keys: RedisKeys;
    private readonly ttl: number;
    private readonly connection: RedisConnection;

    constructor(
        @inject(REDIS_CONFIG) { namePrefix, ttl }: CreateArgs,
        @inject(REDIS_CONNECTION) connection: RedisConnection,
    ) {
        super();
        this.keys = redisKeys(namePrefix);
        this.ttl = ttl * 24 * 60 * 60;
        this.connection = connection;
    }

    async loadTestInfos(tests: TestItem[]): Promise<Map<string, TestSortItem>> {
        const client = await this.connection.getClient();
        const created = new Date().getTime();
        const ops = client.multi();
        const setOptions: SetOptions = { NX: true, EX: this.ttl };
        const testInfoKeys = tests.map((test) => this.keys.testInfo(test.testId));
        for (const keys of testInfoKeys) {
            ops.set(keys.ema, 0, setOptions).set(keys.created, created, setOptions);
        }
        await ops.exec();

        const emaKeys = testInfoKeys.map((keys) => keys.ema);
        const failsKeys = testInfoKeys.map((keys) => keys.fails);
        const [emaValues, failsValues] = await Promise.all([client.mGet(emaKeys), client.mGet(failsKeys)]);

        const testInfo = new Map<string, TestSortItem>();
        tests.forEach((test, i) => {
            testInfo.set(test.testId, {
                ema: +(emaValues[i] ?? 0),
                fails: +(failsValues[i] ?? 0),
            });
        });
        return testInfo;
    }

    async saveRunData(runId: string, testRun: TestRun, tests: TestItem[]): Promise<void> {
        const client = await this.connection.getClient();
        const keys = this.keys.run(runId);
        const setOptions: SetOptions = { EX: this.ttl };
        const { remainingCount = 0, remainingTime = 0 } = testRun.config;
        const config = { ...testRun.config, remainingCount: 0, remainingTime: 0 };
        const pipeline = client
            .multi()
            .set(keys.config, JSON.stringify(config), setOptions)
            .set(keys.status, RunStatus.Created, setOptions)
            .set(keys.updated, testRun.updated, setOptions)
            .set(keys.remainingCount, remainingCount, setOptions)
            .set(keys.remainingTime, remainingTime, setOptions);
        const groupByProject = testRun.config.options.grouping === Grouping.Project;
        for (const test of tests) {
            const project = groupByProject && test.meta.projects.length === 1 ? test.meta.projects[0] : undefined;
            pipeline.rPush(keys.queue(project), JSON.stringify(test));
        }
        await pipeline.exec();
    }
}
