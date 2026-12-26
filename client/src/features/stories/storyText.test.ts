import { describe, it, expect } from 'vitest';
import type { FullStory } from '@/shared/api/stories';
import { isCreatedFrom, isSaveOf, sameText } from './storyText';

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

describe('isCreatedFrom', () => {
    const sent = { title: ' The mill ', content: 'Text\n', date: '1901', place: { name: 'Milltown', lat: 1, lng: 2 }, people: ['N_a'], private: true };
    const made = { title: 'The mill', date: '1901', place: { lng: 2, lat: 1, name: 'Milltown' }, private: true };

    it('recognises the story made from what was sent, also with a photo added', () => {
        expect(isCreatedFrom(story('Text', made), sent)).toBe(true);
        expect(isCreatedFrom(story('Text', { ...made, assets: ['a.jpg'] }), sent)).toBe(true);
        expect(isCreatedFrom(story('', { title: 'T', date: undefined }), { title: 'T' })).toBe(true);
    });

    it('is false when anything the editor writes differs', () => {
        expect(isCreatedFrom(story('Other', made), sent)).toBe(false);
        for (const other of [{ title: 'X' }, { date: undefined }, { place: undefined }, { private: false }]) {
            expect(isCreatedFrom(story('Text', { ...made, ...other }), sent), JSON.stringify(other)).toBe(false);
        }
        // Left out when it was made, so it should have none
        expect(isCreatedFrom(story('', { title: 'T', date: '1901' }), { title: 'T' })).toBe(false);
    });
});
