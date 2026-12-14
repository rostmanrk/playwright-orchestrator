import { MySqlContainer } from '@testcontainers/mysql';
import { defineStorageSuite } from '../utils/storage-suite.js';

// The test servers have no TLS, so MySQL 8's caching_sha2_password needs the server's public key
const storageOptions = (connectionString: string) => [
    'mysql',
    '--connection-string',
    connectionString,
    '--allow-public-key-retrieval',
];

defineStorageSuite('mysql', async () => {
    const connectionString = process.env.MYSQL_CONNECTION_STRING;
    if (connectionString) return { storageOptions: storageOptions(connectionString) };
    const container = await new MySqlContainer('mysql:8.0.31').start();
    return {
        storageOptions: storageOptions(container.getConnectionUri()),
        stop: () => container.stop(),
    };
});
