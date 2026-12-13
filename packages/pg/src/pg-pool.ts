import { injectable, inject, preDestroy } from 'inversify';
import type { CreateArgs } from './create-args.js';
import pg from 'pg';
import { PG_CONFIG } from './symbols.js';

@injectable()
export class PgPool {
    private readonly pool: pg.Pool;
    readonly query: pg.Pool['query'];

    constructor(@inject(PG_CONFIG) { connectionString, sslCa, sslCert, sslKey }: CreateArgs) {
        const config: pg.PoolConfig = { connectionString };
        config.ssl = sslCa || sslCert || sslKey ? {} : undefined;
        if (sslCa) config.ssl!.ca = sslCa;
        if (sslCert && sslKey) {
            config.ssl!.cert = sslCert;
            config.ssl!.key = sslKey;
        }
        this.pool = new pg.Pool(config);
        // Unhandled 'error' exits Node; the pool replaces broken connections (docs/decisions/0011)
        this.pool.on('error', (error) => {
            console.error(`Postgres connection error: ${error.message}`);
        });
        // Connections in use emit on themselves; their queries already reject with the error.
        this.pool.on('connect', (client) => {
            client.on('error', () => {});
        });
        this.query = this.pool.query.bind<pg.Pool['query']>(this.pool);
    }

    /** Rolls back when `work` throws; when the rollback fails too, throws the `work` error and drops the connection */
    async transaction<T>(work: (client: pg.PoolClient) => Promise<T>): Promise<T> {
        const client = await this.pool.connect();
        let connectionBroken = false;
        try {
            await client.query('BEGIN');
            const result = await work(client);
            await client.query('COMMIT');
            return result;
        } catch (error) {
            connectionBroken = await client.query('ROLLBACK').then(
                () => false,
                () => true,
            );
            throw error;
        } finally {
            client.release(connectionBroken);
        }
    }

    @preDestroy()
    async dispose(): Promise<void> {
        if (this.pool.ending) return;
        await this.pool.end();
    }
}
