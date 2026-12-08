import { defineConfig } from 'vitest/config';
import { execSync } from 'node:child_process';

// Vite does not understand the .cts extension (CommonJS TypeScript).
// This plugin strips TypeScript syntax from .cts files so they can be
// imported in tests that transitively pull in annotations.cts.
const ctsPlugin = {
    name: 'cts-transform',
    async transform(code: string, id: string) {
        if (!id.endsWith('.cts')) return;
        // esbuild is a transitive dep of vite — always available at runtime.
        const { transform } = (await import('esbuild')) as any;
        const result = await transform(code, { loader: 'ts', format: 'cjs' });
        return { code: result.code, map: result.map };
    },
};

function getDockerHost(): string | undefined {
    if (process.env.DOCKER_HOST) return process.env.DOCKER_HOST;
    try {
        const socket = execSync("podman machine inspect --format '{{.ConnectionInfo.PodmanSocket.Path}}'", {
            timeout: 1000,
            encoding: 'utf8',
        }).trim();
        if (socket) return `unix://${socket}`;
    } catch {}
    return undefined;
}

const dockerHost = getDockerHost();

export default defineConfig({
    plugins: [ctsPlugin],
    test: {
        // Restores every vi.spyOn after each test, so test files need no afterEach for it
        restoreMocks: true,
        env: {
            ...(dockerHost ? { DOCKER_HOST: dockerHost } : {}),
            TESTCONTAINERS_RYUK_DISABLED: 'true',
        },
        projects: [
            { extends: true, test: { name: 'unit', include: ['tests/unit/**/*.test.ts'] } },
            {
                extends: true,
                // These spawn the built CLI and Playwright
                test: {
                    name: 'integration',
                    include: ['tests/integration/**/*.test.ts'],
                    testTimeout: 60_000,
                    hookTimeout: 60_000,
                },
            },
            {
                extends: true,
                // These start a database container and run whole test runs across shards
                test: {
                    name: 'e2e',
                    include: ['tests/e2e/**/*.test.ts'],
                    globalSetup: ['tests/utils/web-server.ts'],
                    testTimeout: 120_000,
                    hookTimeout: 60_000,
                },
            },
        ],
    },
});
