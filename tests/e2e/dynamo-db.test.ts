import { GenericContainer } from 'testcontainers';
import { defineStorageSuite } from '../utils/storage-suite.js';

defineStorageSuite(
    'dynamo-db',
    async () => {
        process.env.AWS_ACCESS_KEY_ID = 'local';
        process.env.AWS_SECRET_ACCESS_KEY = 'local';
        process.env.AWS_REGION = 'local';
        const endpointUrl = process.env.DYNAMO_ENDPOINT_URL;
        if (endpointUrl) return { storageOptions: ['dynamo-db', '--endpoint-url', endpointUrl] };
        const container = await new GenericContainer('amazon/dynamodb-local').withExposedPorts(8000).start();
        return {
            storageOptions: [
                'dynamo-db',
                '--endpoint-url',
                `http://${container.getHost()}:${container.getMappedPort(8000)}`,
            ],
            stop: () => container.stop(),
        };
    },
    {
        knownFailures: [
            // getNextTestByProject filters on a `ps` attribute that is never written
            'claim-by-project',
            // the repeat run counts only failed tests, not tests never claimed
            'repeat-run-requeue',
            // getReportData returns tests without a result
            'report-rows',
            // lastSuccessfulRunTimestamp is 0
            'report-never-passed',
        ],
    },
);
