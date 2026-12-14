import { injectable, inject, preDestroy } from 'inversify';
import type { CreateArgs } from './create-args.js';
import { createPool, Pool, PoolConnection, SslOptions } from 'mysql2/promise';
import { MYSQL_CONFIG } from './symbols.js';
import { withDeadlockRetry } from './deadlock-retry.js';

@injectable()
export class MySQLPool {
    private readonly pool: Pool;
    readonly query: Pool['query'];

    constructor(@inject(MYSQL_CONFIG) args: CreateArgs) {
        const { connectionString, allowPublicKeyRetrieval, serverPublicKey } = args;
        const url = new URL(connectionString);
        if (url.protocol !== 'mysql:') throw new Error('Invalid connection string');
        this.pool = createPool({
            host: url.hostname,
            port: Number(url.port),
            user: url.username,
            password: url.password,
            database: url.pathname.substring(1),
            ssl: createSslConfig(args),
            allowPublicKeyRetrieval,
            serverPublicKey,
            multipleStatements: true,
        });
        this.query = this.pool.query.bind<Pool['query']>(this.pool);
    }

    /**
     * Rolls back when `work` throws; when the rollback fails too, throws the `work` error and drops the connection.
     * A deadlock victim runs again on a new connection, so `work` must be safe to repeat.
     */
    transaction<T>(
        work: (connection: PoolConnection) => Promise<T>,
        { readCommitted = false }: { readCommitted?: boolean } = {},
    ): Promise<T> {
        return withDeadlockRetry(async () => {
            const connection = await this.pool.getConnection();
            let connectionBroken = false;
            try {
                if (readCommitted) await connection.query('SET TRANSACTION ISOLATION LEVEL READ COMMITTED');
                await connection.beginTransaction();
                const result = await work(connection);
                await connection.commit();
                return result;
            } catch (error) {
                connectionBroken = await connection.rollback().then(
                    () => false,
                    () => true,
                );
                throw error;
            } finally {
                if (connectionBroken) connection.destroy();
                else connection.release();
            }
        });
    }

    @preDestroy()
    async dispose(): Promise<void> {
        await this.pool.end();
    }
}

function createSslConfig({
    sslCa,
    sslCert,
    sslKey,
    sslPassphrase,
    sslProfile,
    sslRejectUnauthorized,
    sslVerifyServerCertificate,
}: CreateArgs): SslOptions | string | undefined {
    if (!sslCa && !sslCert && !sslKey && !sslProfile) return undefined;
    return (
        sslProfile ?? {
            ca: sslCa,
            cert: sslCert,
            key: sslKey,
            passphrase: sslPassphrase,
            rejectUnauthorized: sslRejectUnauthorized,
            verifyIdentity: sslVerifyServerCertificate,
        }
    );
}
