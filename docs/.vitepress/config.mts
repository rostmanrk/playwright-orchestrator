import { resolve } from 'node:path';
import { defineConfig } from 'vitepress';
import llmstxt, { copyOrDownloadAsMarkdownButtons } from 'vitepress-plugin-llms';
import { githubLinks, rewriteMarkdownOutput } from './github-links.js';
import { adrSidebarItems } from './sidebar.js';

const repoUrl = 'https://github.com/rostmanrk/playwright-orchestrator';
const blobUrl = `${repoUrl}/blob/${process.env.DOCS_REF || 'main'}`;
const repoRoot = resolve(import.meta.dirname, '../..');
const siteOrigin = 'https://rostmanrk.github.io';
const base = '/playwright-orchestrator/';
const tagline =
    'A distributed, queue-based test runner for Playwright — replaces static sharding with dynamic worker scheduling.';

export default defineConfig({
    title: 'Playwright Orchestrator',
    description: tagline,
    base,
    cleanUrls: true,
    rewrites: { 'README.md': 'developers.md' },
    markdown: {
        config(md) {
            md.use(githubLinks, { repoRoot, blobUrl });
            md.use(copyOrDownloadAsMarkdownButtons);
        },
    },
    vite: {
        plugins: [
            llmstxt({
                domain: siteOrigin,
                title: 'Playwright Orchestrator',
                description: tagline,
                details:
                    'Workers pull Playwright tests from a shared queue in a storage backend (file, PostgreSQL, MySQL, MongoDB, DynamoDB or Redis), ordered by an exponential moving average of past durations and failures. The guide pages cover installation, the CLI and adapters; the architecture pages and decision records explain how it works inside.',
            }),
        ],
    },
    buildEnd(siteConfig) {
        rewriteMarkdownOutput(siteConfig.outDir, {
            repoRoot,
            blobUrl,
            siteUrl: `${siteOrigin}${base.slice(0, -1)}`,
        });
    },
    themeConfig: {
        search: { provider: 'local' },
        socialLinks: [{ icon: 'github', link: repoUrl }],
        editLink: { pattern: `${repoUrl}/edit/main/docs/:path`, text: 'Edit this page on GitHub' },
        nav: [
            { text: 'Guide', link: '/guide/getting-started' },
            { text: 'Developers', link: '/developers' },
            { text: 'Changelog', link: '/changelog' },
        ],
        sidebar: [
            {
                text: 'Guide',
                items: [
                    { text: 'Getting started', link: '/guide/getting-started' },
                    { text: 'How it works', link: '/guide/how-it-works' },
                    { text: 'Why not native sharding?', link: '/guide/why-not-native-sharding' },
                    { text: 'Batching and grouping', link: '/guide/batching-and-grouping' },
                    {
                        text: 'Storage adapters',
                        link: '/guide/adapters',
                        collapsed: false,
                        items: [
                            { text: 'File', link: '/guide/adapters/file' },
                            { text: 'DynamoDB', link: '/guide/adapters/dynamo-db' },
                            { text: 'PostgreSQL', link: '/guide/adapters/pg' },
                            { text: 'MySQL', link: '/guide/adapters/mysql' },
                            { text: 'Redis', link: '/guide/adapters/redis' },
                            { text: 'MongoDB', link: '/guide/adapters/mongo' },
                        ],
                    },
                    { text: 'Commands and options', link: '/guide/cli' },
                    { text: 'Migration guide', link: '/guide/migration' },
                    { text: 'Changelog', link: '/changelog' },
                    { text: 'Releasing', link: '/guide/releasing' },
                ],
            },
            { text: 'Developers', items: [{ text: 'Overview', link: '/developers' }] },
            {
                text: 'Architecture',
                items: [
                    { text: 'Overview', link: '/architecture/overview' },
                    { text: 'Scheduling', link: '/architecture/scheduling' },
                    { text: 'Test selection', link: '/architecture/test-selection' },
                    { text: 'Shard lifecycle', link: '/architecture/shard-lifecycle' },
                    { text: 'Test status', link: '/architecture/test-status' },
                    { text: 'Adapters', link: '/architecture/adapters' },
                ],
            },
            { text: 'Decisions', collapsed: true, items: adrSidebarItems(resolve(repoRoot, 'docs/decisions')) },
        ],
    },
});
