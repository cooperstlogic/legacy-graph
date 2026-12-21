import { describe, it, expect } from 'vitest';
import { navStatus, systemStatusPollMs } from './navStatus';

describe('navStatus (SPECIFICATION.md §6.2.2 System status indicator)', () => {
    it('is ready, with the people count, once the graph has loaded', () => {
        expect(navStatus({ hydrationState: 'ready' }, 162)).toEqual({ state: 'ready', label: 'Ready', count: '162 people' });
        expect(navStatus({ hydrationState: 'ready' }, 1).count).toBe('1 person');
        expect(navStatus({ hydrationState: 'ready' }, 0).count).toBe('0 people');
        expect(navStatus({ hydrationState: 'ready' }, 12345).count).toBe('12,345 people');
    });

    it('has no count until the people count is known', () => {
        expect(navStatus({ hydrationState: 'ready' }, undefined)).toEqual({ state: 'ready', label: 'Ready', count: null });
    });

    it('is loading while the status is fetched or the graph hydrates', () => {
        expect(navStatus({ isLoading: true }, undefined)).toMatchObject({ state: 'loading', label: 'Connecting…' });
        expect(navStatus({ hydrationState: 'loading' }, 10)).toEqual({ state: 'loading', label: 'Loading', count: null });
    });

    it('is an error when the status cannot be fetched', () => {
        expect(navStatus({ isError: true }, 10)).toEqual({ state: 'error', label: 'Offline', count: null });
        expect(navStatus({ isError: true, hydrationState: 'ready' }, 10).state).toBe('error');
    });
});

describe('systemStatusPollMs', () => {
    it('polls every second while loading, and every 30 s once ready, so a lost server or a rebuild shows', () => {
        expect(systemStatusPollMs(undefined)).toBe(1_000);
        expect(systemStatusPollMs({ hydrationState: 'loading' })).toBe(1_000);
        expect(systemStatusPollMs({ hydrationState: 'ready' })).toBe(30_000);
    });
});
