import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import type { MarkdownEnv, MarkdownRenderer } from 'vitepress';

interface LinkOptions {
    repoRoot: string;
    blobUrl: string;
}

interface OutputLinkOptions extends LinkOptions {
    siteUrl: string;
}

const absoluteHref = /^([a-z][a-z0-9+.-]*:|#|\/)/i;

/**
 * Resolves a relative href of a page in `pageDir`. Targets outside `docs/` become GitHub blob URLs.
 * Targets inside `docs/` become absolute site URLs when `siteUrl` is given, and are left alone otherwise.
 */
function rewriteRelativeLink(
    href: string,
    pageDir: string,
    options: LinkOptions & { siteUrl?: string },
): string | undefined {
    if (absoluteHref.test(href)) return undefined;
    const hashIndex = href.indexOf('#');
    const linkPath = hashIndex === -1 ? href : href.slice(0, hashIndex);
    const hash = hashIndex === -1 ? '' : href.slice(hashIndex);
    const target = resolve(pageDir, decodeURIComponent(linkPath));
    const docsRoot = join(options.repoRoot, 'docs');
    if (target === docsRoot || target.startsWith(docsRoot + sep)) {
        if (!options.siteUrl) return undefined;
        return `${options.siteUrl}/${relative(docsRoot, target).split(sep).join('/')}${hash}`;
    }
    return `${options.blobUrl}/${relative(options.repoRoot, target).split(sep).join('/')}${hash}`;
}

/** Rewrites relative links that leave `docs/` (source files, the README) to their GitHub URL. */
export function githubLinks(md: MarkdownRenderer, options: LinkOptions): void {
    md.core.ruler.push('github_links', (state) => {
        const env = state.env as MarkdownEnv;
        if (!env.path) return;
        const pageDir = dirname(env.path);
        for (const blockToken of state.tokens) {
            for (const token of blockToken.children ?? []) {
                if (token.type !== 'link_open') continue;
                const href = token.attrGet('href');
                const rewritten = href ? rewriteRelativeLink(href, pageDir, options) : undefined;
                if (rewritten) token.attrSet('href', rewritten);
            }
        }
    });
}

const pageUrlLine = /^url: (\S+)$/m;
const markdownLink = /\]\(([^)\s]+)\)/g;

function rewriteMarkdownSection(section: string, options: OutputLinkOptions): string {
    const pageUrl = pageUrlLine.exec(section)?.[1];
    if (!pageUrl?.startsWith(options.siteUrl + '/')) return section;
    const pagePath = pageUrl.slice(options.siteUrl.length + 1);
    const pageDir = dirname(join(options.repoRoot, 'docs', pagePath));
    return section.replace(markdownLink, (match, href: string) => {
        const rewritten = rewriteRelativeLink(href, pageDir, options);
        return rewritten ? `](${rewritten})` : match;
    });
}

/**
 * The llms plugin copies raw Markdown into the build output, where relative links resolve against the wrong URL.
 * Rewrites them to absolute URLs in every `.md` page copy and in `llms-full.txt`, section by section.
 */
export function rewriteMarkdownOutput(outDir: string, options: OutputLinkOptions): void {
    const files = readdirSync(outDir, { recursive: true, encoding: 'utf8' }).filter(
        (file) => file.endsWith('.md') || file === 'llms-full.txt',
    );
    for (const file of files) {
        const path = join(outDir, file);
        const content = readFileSync(path, 'utf8');
        const sections = content.split(/(?=^---\nurl: )/m);
        const rewritten = sections.map((section) => rewriteMarkdownSection(section, options)).join('');
        if (rewritten !== content) writeFileSync(path, rewritten);
    }
}
