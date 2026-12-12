import { describe, it, expect } from 'vitest';
import { branchLabel, formatDuration, gitStatusPollMs, heapUsage, relativeTime } from './gitFormat';

describe('relativeTime', () => {
    const now = Date.UTC(2026, 11, 12, 12, 0, 0);

    it('says "just now" under a minute', () => {
        expect(relativeTime(now - 30_000, now)).toBe('just now');
        expect(relativeTime(now + 5_000, now)).toBe('just now');
    });

    it('uses the largest whole unit', () => {
        expect(relativeTime(now - 5 * 60_000, now)).toBe('5 minutes ago');
        expect(relativeTime(now - 60 * 60_000, now)).toBe('1 hour ago');
        expect(relativeTime(now - 3 * 86_400_000, now)).toBe('3 days ago');
        expect(relativeTime(now - 400 * 86_400_000, now)).toBe('last year');
    });
});

describe('branchLabel', () => {
    it('shows HEAD for a detached HEAD', () => {
        expect(branchLabel(null)).toBe('HEAD');
    });

    it('keeps names up to 16 characters and truncates longer ones with an ellipsis', () => {
        expect(branchLabel('main')).toBe('main');
        expect(branchLabel('exactly-16-chars')).toBe('exactly-16-chars');
        expect(branchLabel('feature/very-long-branch-name')).toBe('feature/very-lo…');
        expect(branchLabel('feature/very-long-branch-name')).toHaveLength(16);
    });
});

describe('gitStatusPollMs', () => {
    it('polls every 5 s while dirty or pending, every 30 s when clean', () => {
        expect(gitStatusPollMs({ dirty: true, hasPending: false })).toBe(5_000);
        expect(gitStatusPollMs({ dirty: false, hasPending: true })).toBe(5_000);
        expect(gitStatusPollMs({ dirty: false, hasPending: false })).toBe(30_000);
        expect(gitStatusPollMs(undefined)).toBe(30_000);
    });
});

describe('heapUsage', () => {
    it('is the used share of the heap limit, as a whole percent', () => {
        expect(heapUsage({ heapUsedMB: 42, heapLimitMB: 120, heapWarning: false })).toEqual({ percent: 35, level: 'ok' });
    });

    it('is a warning when the server says so, critical from 90%', () => {
        expect(heapUsage({ heapUsedMB: 95, heapLimitMB: 120, heapWarning: true })?.level).toBe('warning');
        expect(heapUsage({ heapUsedMB: 110, heapLimitMB: 120, heapWarning: true })?.level).toBe('critical');
    });

    it('is null when the server reports no heap figures', () => {
        expect(heapUsage({})).toBeNull();
        expect(heapUsage({ heapUsedMB: 10, heapLimitMB: 0 })).toBeNull();
    });
});

describe('formatDuration', () => {
    it('uses ms under a second and one-decimal seconds above', () => {
        expect(formatDuration(240)).toBe('240 ms');
        expect(formatDuration(1234)).toBe('1.2s');
        expect(formatDuration(65_000)).toBe('65.0s');
    });
});
