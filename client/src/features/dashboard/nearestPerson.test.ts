import { describe, expect, it } from 'vitest';
import { nearestPerson } from './FamilyGraphPanel/layout';

const people = [{ id: 'a', x: 0, y: 0 }, { id: 'b', x: 30, y: 0 }, { id: 'unplaced' }];

describe('nearestPerson', () => {
    it('a mouse has to be on the person', () => {
        expect(nearestPerson(people, { x: 5, y: 0 }, 1, false)?.id).toBe('a');
        expect(nearestPerson(people, { x: 12, y: 0 }, 1, false)).toBeNull();
    });
    it('a finger reaches the nearest one within 22 px on screen, at every zoom', () => {
        expect(nearestPerson(people, { x: 12, y: 0 }, 1, true)?.id).toBe('a');
        expect(nearestPerson(people, { x: 18, y: 0 }, 1, true)?.id).toBe('b');
        expect(nearestPerson(people, { x: 0, y: 23 }, 1, true)).toBeNull();
        expect(nearestPerson(people, { x: 0, y: 40 }, 0.5, true)?.id).toBe('a');
        expect(nearestPerson(people, { x: 0, y: 12 }, 4, true)).toBeNull();
    });
});
