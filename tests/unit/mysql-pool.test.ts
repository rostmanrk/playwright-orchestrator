import { afterEach, describe, it, expect, vi } from 'vitest';
import { MySQLPool } from '../../packages/mysql/src/mysql-pool.js';

const pools: MySQLPool[] = [];

afterEach(async () => {
    for (const pool of pools.splice(0)) await pool.dispose();
});

function deadlock() {
    return Object.assign(new Error('Deadlock found when trying to get lock'), { errno: 1213 });
}

/**
 * A pool whose connections record each call in `steps`. `work` fails with the next error of `workErrors`, then
 * returns `result`; `failing` fails the other calls by name.
 */
function makeTransactionPool({
    workErrors = [],
    failing = {},
}: { workErrors?: Error[]; failing?: Record<string, Error> } = {}) {
    const mysqlPool = new MySQLPool({
        connectionString: 'mysql://user:password@localhost:3306/test',
        tableNamePrefix: 'test',
    });
    pools.push(mysqlPool);
    const steps: string[] = [];
    const step = (name: string) => () => {
        steps.push(name);
        const error = failing[name];
        return error ? Promise.reject(error) : Promise.resolve();
    };
    const connection = {
        query: vi.fn((statement: string) => step(statement)()),
        beginTransaction: vi.fn(step('begin')),
        commit: vi.fn(step('commit')),
        rollback: vi.fn(step('rollback')),
        release: vi.fn(() => void steps.push('release')),
        destroy: vi.fn(() => void steps.push('destroy')),
    };
    const getConnection = vi
        .spyOn((mysqlPool as unknown as { pool: { getConnection(): Promise<unknown> } }).pool, 'getConnection')
        .mockImplementation(() => Promise.resolve(connection));
    const work = () => {
        steps.push('work');
        const error = workErrors.shift();
        return error ? Promise.reject(error) : Promise.resolve('result');
    };
    return { mysqlPool, steps, getConnection, work };
}

describe('MySQLPool.transaction', () => {
    it('commits, releases the connection and returns what the work returns', async () => {
        const { mysqlPool, steps, work } = makeTransactionPool();

        await expect(mysqlPool.transaction(work)).resolves.toBe('result');

        expect(steps).toEqual(['begin', 'work', 'commit', 'release']);
    });

    it('sets READ COMMITTED before the transaction begins when asked', async () => {
        const { mysqlPool, steps, work } = makeTransactionPool();

        await mysqlPool.transaction(work, { readCommitted: true });

        expect(steps).toEqual(['SET TRANSACTION ISOLATION LEVEL READ COMMITTED', 'begin', 'work', 'commit', 'release']);
    });

    it('rolls back, releases the connection and rethrows when the work fails', async () => {
        const error = new Error('work failed');
        const { mysqlPool, steps, work } = makeTransactionPool({ workErrors: [error] });

        await expect(mysqlPool.transaction(work)).rejects.toBe(error);

        expect(steps).toEqual(['begin', 'work', 'rollback', 'release']);
    });

    it('rolls back and releases the connection when the commit fails', async () => {
        const error = new Error('commit failed');
        const { mysqlPool, steps, work } = makeTransactionPool({ failing: { commit: error } });

        await expect(mysqlPool.transaction(work)).rejects.toBe(error);

        expect(steps).toEqual(['begin', 'work', 'commit', 'rollback', 'release']);
    });

    it('throws the work error and destroys the connection when the rollback fails', async () => {
        const error = new Error('work failed');
        const { mysqlPool, steps, work } = makeTransactionPool({
            workErrors: [error],
            failing: { rollback: new Error('connection lost') },
        });

        await expect(mysqlPool.transaction(work)).rejects.toBe(error);

        expect(steps).toEqual(['begin', 'work', 'rollback', 'destroy']);
    });

    it('runs the whole transaction again on a new connection when it is a deadlock victim', async () => {
        const { mysqlPool, getConnection, work } = makeTransactionPool({ workErrors: [deadlock(), deadlock()] });

        await expect(mysqlPool.transaction(work)).resolves.toBe('result');

        expect(getConnection).toHaveBeenCalledTimes(3);
    });

    it('gives up after five deadlocks and does not retry other errors', async () => {
        const deadlocks = makeTransactionPool({ workErrors: Array.from({ length: 5 }, deadlock) });
        const other = makeTransactionPool({ workErrors: [new Error('duplicate key')] });

        await expect(deadlocks.mysqlPool.transaction(deadlocks.work)).rejects.toMatchObject({ errno: 1213 });
        await expect(other.mysqlPool.transaction(other.work)).rejects.toThrow('duplicate key');

        expect(deadlocks.getConnection).toHaveBeenCalledTimes(5);
        expect(other.getConnection).toHaveBeenCalledOnce();
    });
});
