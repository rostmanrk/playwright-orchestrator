import { rmSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { registerOnExit } from './register-on-exit.js';

const trackedFiles = new Set<string>();

/** A file removed on exit unless `remove` removed it first; a file `remove` fails to remove is still removed on exit */
export function trackTempFile(file: string): { remove(): Promise<void> } {
    trackedFiles.add(file);
    return {
        remove: async () => {
            await rm(file, { force: true });
            trackedFiles.delete(file);
        },
    };
}

/** Runs on exit */
export function removeTrackedTempFiles(): void {
    for (const file of trackedFiles) {
        rmSync(file, { force: true });
    }
    trackedFiles.clear();
}

registerOnExit(removeTrackedTempFiles);
