import { PostgreSqlContainer } from '@testcontainers/postgresql';
import { defineStorageSuite } from '../utils/storage-suite.js';

defineStorageSuite(
    'pg',
    async () => {
        const connectionString = process.env.PG_CONNECTION_STRING;
        if (connectionString) return { storageOptions: ['pg', '--connection-string', connectionString] };
        const container = await new PostgreSqlContainer('postgres:13.3-alpine').start();
        return {
            storageOptions: ['pg', '--connection-string', container.getConnectionUri()],
            stop: () => container.stop(),
        };
    },
    {
        knownFailures: [
            // finishShard skips the status update when the shard finished before
            'finish-shard-reused-id',
            // getReportData returns tests without a result
            'report-rows',
        ],
    },
);
