import { describe, expect, it } from 'vitest';
import { SORTS, chipSorts, firstOrder, lifespan } from './peopleList';

const keys = (sorts: ReadonlyArray<{ key: string }>) => sorts.map(s => s.key);

describe('chipSorts (SPECIFICATION.md §6.6)', () => {
    it('offers every sort that has no column heading at the width', () => {
        expect(keys(chipSorts('mobile'))).toEqual(['last_modified', 'name', 'birthDate', 'deathDate', 'tags', 'assetCount']);
        expect(keys(chipSorts('tablet'))).toEqual(['last_modified', 'tags', 'assetCount']);
        expect(keys(chipSorts('desktop'))).toEqual(['last_modified']);
    });
});

describe('firstOrder', () => {
    it('starts with the newest edit and the most assets, and otherwise ascending', () => {
        expect(Object.fromEntries(SORTS.map(s => [s.key, firstOrder(s.key)]))).toEqual({
            last_modified: 'desc', name: 'asc', birthDate: 'asc', deathDate: 'asc', tags: 'asc', assetCount: 'desc',
        });
    });
});

describe('lifespan', () => {
    it('shows both dates, or says which one is known', () => {
        expect(lifespan('3 MAR 1901', '1970')).toBe('3 MAR 1901 – 1970');
        expect(lifespan('1901', undefined)).toBe('b. 1901');
        expect(lifespan(undefined, '1970')).toBe('d. 1970');
        expect(lifespan('', null)).toBe('—');
    });
});
