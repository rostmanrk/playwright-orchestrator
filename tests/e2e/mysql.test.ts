import { MySqlContainer } from '@testcontainers/mysql';
import { defineStorageSuite } from '../utils/storage-suite.js';

defineStorageSuite('mysql', async () => {
    const connectionString = process.env.MYSQL_CONNECTION_STRING;
    if (connectionString) return { storageOptions: ['mysql', '--connection-string', connectionString] };
    const container = await new MySqlContainer('mysql:8.0.31').start();
    return {
        storageOptions: ['mysql', '--connection-string', container.getConnectionUri()],
        stop: () => container.stop(),
    };
});
