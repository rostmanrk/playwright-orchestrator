import { MySqlContainer } from '@testcontainers/mysql';
import { defineStorageSuite } from '../utils/storage-suite.js';

defineStorageSuite(
    'mysql',
    async () => {
        const connectionString = process.env.MYSQL_CONNECTION_STRING;
        if (connectionString) return { storageOptions: ['mysql', '--connection-string', connectionString] };
        const container = await new MySqlContainer('mysql:8.0.31').start();
        return {
            storageOptions: ['mysql', '--connection-string', container.getConnectionUri()],
            stop: () => container.stop(),
        };
    },
    {
        knownFailures: [
            // finishShard skips the status update when the shard finished before
            'finish-shard-reused-id',
            // history is trimmed by `updated`, which has one-second precision, so saves in the same second tie
            'history-window',
            // getReportData returns tests without a result
            'report-rows',
            // lastSuccessfulRunTimestamp is null
            'report-never-passed',
        ],
    },
);
