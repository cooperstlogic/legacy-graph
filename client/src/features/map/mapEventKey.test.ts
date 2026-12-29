import { describe, it, expect } from 'vitest';
import { findMapEvent, mapEventKey } from './mapEventKey';

describe('mapEventKey', () => {
    // A marriage is on both partners with the same event id
    const events = [{ id: 'm', person_id: 'N_a' }, { id: 'm', person_id: 'N_b' }];

    it('tells the two copies of a marriage apart', () => {
        expect(new Set(events.map(mapEventKey)).size).toBe(2);
        for (const event of events) expect(findMapEvent(events, mapEventKey(event))).toBe(event);
    });

    it('still finds the event of a link that has only its id', () => {
        expect(findMapEvent(events, 'm')).toBe(events[0]);
        expect(findMapEvent(events, 'gone')).toBeUndefined();
    });
});
