import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';

const WEB_SERVER_PORT = 4321;
const PAGE = new URL('../../e2e/web-server-simulation/index.html', import.meta.url);

/**
 * Vitest globalSetup for e2e: serves the page `playwright.config.ts` points its `webServer` at, listening before
 * any test starts, so shards always reuse it. Two shards starting their own server race for the port.
 */
export default async function startWebServer(): Promise<() => Promise<void>> {
    const server = createServer((request, response) => {
        if (request.url !== '/' && request.url !== '/index.html') {
            response.writeHead(404).end();
            return;
        }
        readFile(PAGE).then(
            (page) => response.writeHead(200, { 'content-type': 'text/html' }).end(page),
            () => response.writeHead(500).end(),
        );
    });
    try {
        await new Promise<void>((resolve, reject) => {
            server.once('error', reject);
            server.listen(WEB_SERVER_PORT, resolve);
        });
    } catch (error) {
        // A server someone started by hand is reused, like `reuseExistingServer`
        if ((error as NodeJS.ErrnoException).code === 'EADDRINUSE') return async () => {};
        throw error;
    }
    return () =>
        new Promise<void>((resolve) => {
            server.closeAllConnections();
            server.close(() => resolve());
        });
}
