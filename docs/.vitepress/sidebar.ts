import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { DefaultTheme } from 'vitepress';

export function adrSidebarItems(decisionsDir: string): DefaultTheme.SidebarItem[] {
    return readdirSync(decisionsDir)
        .filter((fileName) => fileName.endsWith('.md'))
        .sort()
        .map((fileName) => {
            const content = readFileSync(join(decisionsDir, fileName), 'utf8');
            const heading = content.split('\n').find((line) => line.startsWith('# '));
            const pageName = fileName.slice(0, -'.md'.length);
            return { text: heading ? heading.slice(2).trim() : pageName, link: `/decisions/${pageName}` };
        });
}
