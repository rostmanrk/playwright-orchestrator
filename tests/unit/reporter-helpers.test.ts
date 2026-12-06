import { describe, it, expect } from 'vitest';
import { formatElapsed } from '../../packages/core/src/reporters/helpers.js';

describe('formatElapsed', () => {
    it.each([
        ['shows one decimal place for under 10 seconds', 500, '0.5s'],
        ['shows one decimal place for under 10 seconds', 1200, '1.2s'],
        ['shows one decimal place for under 10 seconds', 9900, '9.9s'],
        ['shows whole seconds for 10s to 59s', 10_000, '10s'],
        ['shows whole seconds for 10s to 59s', 45_000, '45s'],
        ['shows whole seconds for 10s to 59s', 59_999, '59s'],
        ['shows minutes only when no remaining seconds', 60_000, '1m'],
        ['shows minutes only when no remaining seconds', 120_000, '2m'],
        ['shows minutes and seconds when seconds remain', 90_000, '1m 30s'],
        ['shows minutes and seconds when seconds remain', 330_000, '5m 30s'],
    ])('%s: %i ms → %s', (_rule, milliseconds, expected) => {
        expect(formatElapsed(milliseconds)).toBe(expected);
    });
});
