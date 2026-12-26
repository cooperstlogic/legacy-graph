import { describe, it, expect } from 'vitest';
import type { FullStory } from '@/shared/api/stories';
import { isSaveOf, sameText } from './storyText';

const story = (content: string, metadata: Partial<FullStory['metadata']> = {}) =>
    ({ id: 'S', content, metadata: { title: 'The mill', date: '1901', people: [], assets: [], ...metadata } }) as unknown as FullStory;

describe('isSaveOf', () => {
    const before = story('Old', { place: { name: 'Milltown', lat: 1, lng: 2 } });

    it('recognises a save by what it sent, with the rest as before', () => {
        expect(isSaveOf(story('New\n', { place: { lng: 2, name: 'Milltown', lat: 1 }, assets: ['a.jpg'] }), { content: 'New' }, before)).toBe(true);
        expect(isSaveOf(story('New', { title: 'T', date: undefined, private: true }), { content: 'New', title: ' T ', date: null, place: null, private: true }, before)).toBe(true);
    });

    it('is false when anything the editor writes differs', () => {
        const sent = { content: 'New', title: 'T', date: '1950', place: { name: 'Milltown' }, private: false };
        const saved = { title: 'T', date: '1950', place: { name: 'Milltown' }, private: false };
        expect(isSaveOf(story('New', saved), sent, before)).toBe(true);
        for (const other of [{ title: 'X' }, { date: '1951' }, { date: undefined }, { place: undefined }, { place: { name: 'Elsewhere' } }, { private: true }]) {
            expect(isSaveOf(story('New', { ...saved, ...other }), sent, before), JSON.stringify(other)).toBe(false);
        }
        expect(isSaveOf(story('Theirs', saved), sent, before)).toBe(false);
        // Left out, so it should have stayed
        expect(isSaveOf(story('New', { date: '1950', place: before.metadata.place }), { content: 'New' }, before)).toBe(false);
    });

    it('sameText ignores photos only', () => {
        expect(sameText(story('Old', { assets: ['a.jpg'] }), story('Old'))).toBe(true);
        expect(sameText(story('Old', { title: 'X' }), story('Old'))).toBe(false);
    });
});
