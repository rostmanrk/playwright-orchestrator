import { constants } from 'node:os';

type InterruptHandler = (signal: NodeJS.Signals) => void;

/** Handles the first termination signal instead of exiting. Returns a function that removes the handler. */
export type OnInterrupt = (handler: InterruptHandler) => () => void;

const callbacks: (() => void)[] = [];
const interruptHandlers = new Set<InterruptHandler>();
let handled = false;
let interrupted = false;

function runCallbacks() {
    if (handled) return;
    handled = true;
    for (const callback of callbacks) {
        try {
            callback();
        } catch {
            // Ignore errors during exit handling.
        }
    }
}

function onSignal(signal: NodeJS.Signals) {
    const exitCode = 128 + constants.signals[signal];
    if (!interrupted && interruptHandlers.size > 0) {
        interrupted = true;
        process.exitCode = exitCode;
        for (const handler of interruptHandlers) {
            try {
                handler(signal);
            } catch {
                // Ignore errors during interrupt handling.
            }
        }
        return;
    }
    runCallbacks();
    process.exit(exitCode);
}

for (const signal of ['SIGINT', 'SIGHUP', 'SIGTERM'] as const) {
    process.on(signal, onSignal);
}

process.on('exit', runCallbacks);

export function registerOnExit(callback: () => void) {
    callbacks.push(callback);
}

export const registerOnInterrupt: OnInterrupt = (handler) => {
    interruptHandlers.add(handler);
    return () => interruptHandlers.delete(handler);
};
