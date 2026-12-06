import { GenericContainer, Wait } from 'testcontainers';
import { defineStorageSuite } from '../utils/storage-suite.js';

defineStorageSuite('mongo', async () => {
    const connectionString = process.env.MONGO_CONNECTION_STRING;
    if (connectionString) {
        return {
            storageOptions: ['mongo', '--connection-string', connectionString, '--db', process.env.MONGO_DB ?? 'test'],
        };
    }
    const container = await new GenericContainer('mongo:7')
        .withExposedPorts(27017)
        .withWaitStrategy(Wait.forLogMessage(/waiting for connections/i))
        .start();
    const uri = `mongodb://${container.getHost()}:${container.getMappedPort(27017)}/`;
    return {
        storageOptions: ['mongo', '--connection-string', uri, '--db', 'test'],
        stop: () => container.stop(),
    };
});
