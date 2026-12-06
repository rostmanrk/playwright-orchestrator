import type { TestItem } from '../types/adapters.js';

export function escapeRegex(str: string): string {
    return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const TAGS = '(?: @\\S+)*$';

/** `--grep` fallback for Playwright < 1.56 and titles with `›` (docs/decisions/0005) */
export function makeGrepPatterns({ file, projects, titlePath, children }: TestItem['meta']): string[] {
    return projects.flatMap((project) => {
        const prefix = `(?:^| )${escapeRegex(project)} (?:\\S*/)?${[file, ...titlePath].map(escapeRegex).join(' ')}`;
        if (!children) return [`${prefix}${TAGS}`];
        return children.map((child) => `${prefix} (?:.+ )?${escapeRegex(child)}${TAGS}`);
    });
}
