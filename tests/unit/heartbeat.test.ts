import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { startHeartbeat } from '../../packages/core/src/runner/heartbeat.js';
import { deferred } from '../utils/deferred.js';

const HEARTBEAT_INTERVAL = 1000;

describe('startHeartbeat', () => {
    beforeEach(() => {
        vi.useFakeTimers({ now: 0 });
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it('beats every interval until stopped, and waits for a beat in flight when stopped', async () => {
        const heartbeat = vi.fn(() => Promise.resolve());
        const stop = startHeartbeat(heartbeat, HEARTBEAT_INTERVAL, vi.fn());
        expect(heartbeat).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(HEARTBEAT_INTERVAL);
        expect(heartbeat).toHaveBeenCalledTimes(1);
        await vi.advanceTimersByTimeAsync(HEARTBEAT_INTERVAL);
        expect(heartbeat).toHaveBeenCalledTimes(2);

        const beat = deferred();
        heartbeat.mockReturnValueOnce(beat.promise);
        await vi.advanceTimersByTimeAsync(HEARTBEAT_INTERVAL);
        let stopped = false;
        const stopping = stop().then(() => {
            stopped = true;
        });
        await vi.advanceTimersByTimeAsync(0);
        expect(stopped).toBe(false);
        beat.resolve();
        await stopping;

        await vi.advanceTimersByTimeAsync(5 * HEARTBEAT_INTERVAL);
        expect(heartbeat).toHaveBeenCalledTimes(3);
    });

    it('only warns when a heartbeat fails and keeps beating', async () => {
        const heartbeat = vi.fn(() => Promise.resolve());
        const warn = vi.fn();
        heartbeat.mockRejectedValueOnce(new Error('connection lost'));
        const stop = startHeartbeat(heartbeat, HEARTBEAT_INTERVAL, warn);
        await vi.advanceTimersByTimeAsync(HEARTBEAT_INTERVAL);
        expect(warn).toHaveBeenCalledWith('Heartbeat failed: connection lost');
        await vi.advanceTimersByTimeAsync(HEARTBEAT_INTERVAL);
        expect(heartbeat).toHaveBeenCalledTimes(2);
        await stop();
    });
});
