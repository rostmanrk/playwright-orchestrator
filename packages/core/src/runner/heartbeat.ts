/**
 * Calls `beat` every `intervalMs` until stopped. A failed beat only warns.
 * Returns a function that stops the heartbeat and waits for a beat in flight.
 */
export function startHeartbeat(
    beat: () => Promise<void>,
    intervalMs: number,
    warn: (message: string) => void,
): () => Promise<void> {
    let stopped = false;
    let timer: NodeJS.Timeout | undefined;
    let inFlight: Promise<void> = Promise.resolve();
    const beatAndSchedule = async () => {
        await beat().catch((error: unknown) => {
            warn(`Heartbeat failed: ${error instanceof Error ? error.message : String(error)}`);
        });
        if (!stopped) schedule();
    };
    const schedule = () => {
        timer = setTimeout(() => {
            inFlight = beatAndSchedule();
        }, intervalMs);
    };
    schedule();
    return async () => {
        stopped = true;
        clearTimeout(timer);
        await inFlight;
    };
}
