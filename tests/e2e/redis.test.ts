import { RedisContainer } from '@testcontainers/redis';
import { defineStorageSuite } from '../utils/storage-suite.js';

defineStorageSuite(
    'redis',
    async () => {
        const connectionString = process.env.REDIS_CONNECTION_STRING;
        if (connectionString) return { storageOptions: ['redis', '--connection-string', connectionString] };
        const container = await new RedisContainer('redis:7.2').start();
        return {
            storageOptions: ['redis', '--connection-string', container.getConnectionUrl()],
            stop: () => container.stop(),
        };
    },
    {
        knownFailures: [
            // the repeat run counts only failed tests, not tests never claimed
            'repeat-run-requeue',
            // failed tests are queued in the order their results were saved
            'repeat-run-order',
        ],
    },
);
