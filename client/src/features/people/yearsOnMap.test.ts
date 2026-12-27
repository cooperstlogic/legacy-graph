import { describe, expect, it } from 'vitest';
import { yearsOnMap } from './yearsOnMap';

const location = { name: 'Millbrook', lat: 1, lng: 2 };

describe('yearsOnMap', () => {
    it('spans the dated events with a position, to the end of the last', () => {
        expect(yearsOnMap([
            { sort_date: '1950-01-01', sort_end_date: '1963-05-01', location },
            { sort_date: '1921-02-03', location },
            { sort_date: '1999-01-01', location: { name: 'Elsewhere' } },
            { sort_date: '1880-01-01', location: 'Bare text' },
        ])).toEqual({ from: 1921, to: 1963 });
    });
    it('is null without any', () => {
        expect(yearsOnMap([{ location }, { sort_date: '1900-01-01' }])).toBeNull();
    });
});
