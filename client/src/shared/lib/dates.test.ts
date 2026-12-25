import { describe, expect, it } from 'vitest';
import { yearOf } from './dates';

describe('yearOf', () => {
    it('finds the year in a date as written', () => {
        expect(yearOf('2 MAY 1928')).toBe('1928');
        expect(yearOf('1928-05-02')).toBe('1928');
        expect(yearOf('about 1799')).toBe('1799');
        expect(yearOf('about 980')).toBe('980');
        expect(yearOf('12 JAN 0980')).toBe('0980');
        expect(yearOf('between 12 SEP 1901 and 14 SEP 1902')).toBe('1901');
    });

    it('is null without one', () => {
        expect(yearOf('in the great flood')).toBeNull();
        expect(yearOf('')).toBeNull();
        expect(yearOf(undefined)).toBeNull();
    });
});
