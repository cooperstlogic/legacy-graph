import { describe, it, expect } from 'vitest';
import { storyMediaToast } from './storyMediaToast';

describe('storyMediaToast', () => {
    it('reports a plain removal', () => {
        expect(storyMediaToast(false, { fileDeleted: false, notListed: false })).toBe('Photo removed from story');
    });

    it('reports a deleted file', () => {
        expect(storyMediaToast(true, { fileDeleted: true, notListed: false })).toBe('Photo deleted');
    });

    it('reports a file kept because something else uses it', () => {
        expect(storyMediaToast(true, { fileDeleted: false, notListed: false })).toMatch(/still used elsewhere/);
    });

    it('does not claim the file is used elsewhere when the story no longer listed it', () => {
        for (const permanent of [true, false]) {
            const message = storyMediaToast(permanent, { fileDeleted: false, notListed: true });
            expect(message).not.toMatch(/used elsewhere/);
            expect(message).toMatch(/no longer in this story/);
        }
    });
});
