import { describe, it, expect, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import { PgPool } from '../../packages/pg/src/pg-pool.js';
import type { CreateArgs } from '../../packages/pg/src/create-args.js';

function makePgPool() {
    const args: CreateArgs = { connectionString: 'postgres://localhost:5432/test', tableNamePrefix: 'test' };
    return new PgPool(args);
}

type DriverPool = EventEmitter & { connect(): Promise<unknown> };

function driverPoolOf(pgPool: PgPool): DriverPool {
    return (pgPool as unknown as { pool: DriverPool }).pool;
}

/** A pool whose one connection records each statement and fails the statements in `failing` */
function makeTransactionPool(failing: Record<string, Error> = {}) {
    const pgPool = makePgPool();
    const statements: string[] = [];
    const client = {
        query: vi.fn((statement: string) => {
            statements.push(statement);
            const error = failing[statement];
            return error ? Promise.reject(error) : Promise.resolve();
        }),
        release: vi.fn(),
    };
    vi.spyOn(driverPoolOf(pgPool), 'connect').mockImplementation(() => Promise.resolve(client));
    const work = (connection: { query(statement: string): Promise<unknown> }) =>
        connection.query('work').then(() => 'result');
    return { pgPool, client, statements, work };
}

// An 'error' event with no listener is thrown, which exits the process when it comes from a socket
describe('PgPool', () => {
    it('logs errors from idle connections instead of crashing the process', () => {
        const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
        const pool = driverPoolOf(makePgPool());

        expect(() => pool.emit('error', new Error('Connection terminated unexpectedly'))).not.toThrow();
        expect(consoleError).toHaveBeenCalledWith('Postgres connection error: Connection terminated unexpectedly');
    });

    it('handles errors from connections in use', () => {
        const pool = driverPoolOf(makePgPool());
        const client = new EventEmitter();
        pool.emit('connect', client);

        expect(() => client.emit('error', new Error('Connection terminated unexpectedly'))).not.toThrow();
    });
});

describe('PgPool.transaction', () => {
    it('commits and returns what the work returns', async () => {
        const { pgPool, client, statements, work } = makeTransactionPool();

        await expect(pgPool.transaction(work)).resolves.toBe('result');

        expect(statements).toEqual(['BEGIN', 'work', 'COMMIT']);
        expect(client.release).toHaveBeenCalledExactlyOnceWith(false);
    });

    it('rolls back and rethrows when the work fails', async () => {
        const error = new Error('work failed');
        const { pgPool, client, statements, work } = makeTransactionPool({ work: error });

        await expect(pgPool.transaction(work)).rejects.toBe(error);

        expect(statements).toEqual(['BEGIN', 'work', 'ROLLBACK']);
        expect(client.release).toHaveBeenCalledExactlyOnceWith(false);
    });

    it('rolls back when the commit fails', async () => {
        const error = new Error('commit failed');
        const { pgPool, statements, work } = makeTransactionPool({ COMMIT: error });

        await expect(pgPool.transaction(work)).rejects.toBe(error);

        expect(statements).toEqual(['BEGIN', 'work', 'COMMIT', 'ROLLBACK']);
    });

    it('throws the work error and destroys the connection when the rollback fails', async () => {
        const error = new Error('work failed');
        const { pgPool, client, work } = makeTransactionPool({ work: error, ROLLBACK: new Error('connection lost') });

        await expect(pgPool.transaction(work)).rejects.toBe(error);

        expect(client.release).toHaveBeenCalledExactlyOnceWith(true);
    });
});
