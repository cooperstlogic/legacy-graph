import { afterEach, describe, expect, it } from 'vitest';
import { noteWriteFromResponse } from '@/shared/api/versions';
import {
    beginNotebookSave, discardUnsavedNotebook, notebookKey, resetNotebookSaves, savingNotebookText, unsavedNotebook,
    pendingNotebook,
} from './notebookSaves';

const anna = notebookKey('anna', 'p1');
const begin = (text: string, base = 'v1', key = anna) => beginNotebookSave(key, 'p1', text, base);
const kept = (key = anna) => unsavedNotebook(key)?.text;

describe('notebookSaves', () => {
    afterEach(resetNotebookSaves);

    it('shows the latest text being saved until its save ends', () => {
        const first = begin('one');
        const second = begin('two');
        first.succeeded();
        expect(savingNotebookText(anna)).toBe('two');
        second.succeeded();
        expect(savingNotebookText(anna)).toBeUndefined();
    });

    it('keeps the text of a failed save until a later save succeeds', () => {
        const first = begin('one');
        const second = begin('one two');
        first.failed();
        expect(kept()).toBe('one');
        second.succeeded();
        expect(kept()).toBeUndefined();
    });

    it('keeps nothing when the failure is reported after a later save succeeded', () => {
        const first = begin('one');
        const second = begin('one two');
        second.succeeded();
        expect(first.failed()).toBeUndefined();
        expect(kept()).toBeUndefined();
    });

    it('keeps the newest failed text, also when an earlier save succeeded', () => {
        const first = begin('one');
        const second = begin('two');
        const third = begin('three');
        first.succeeded();
        second.failed();
        third.failed();
        expect(kept()).toBe('three');
    });

    it('an edit starts from the running save, with its base, before an older failed text', () => {
        expect(pendingNotebook(anna)).toBeUndefined();
        begin('one').failed();
        expect(pendingNotebook(anna)?.text).toBe('one');
        begin('two', 'v7');
        expect(pendingNotebook(anna)?.text).toBe('two');
        expect(pendingNotebook(anna)?.base.get()).toBe('v7');
    });

    it('discards only the text it is given', () => {
        const old = begin('one').failed();
        const current = begin('two').failed();
        discardUnsavedNotebook(anna, old);
        expect(kept()).toBe('two');
        discardUnsavedNotebook(anna, current);
        expect(kept()).toBeUndefined();
    });

    it("a kept text's base goes on following this tab's writes", () => {
        begin('one').failed();
        noteWriteFromResponse('person', 'p1', new Response(null, { headers: { ETag: '"v2"', 'X-Previous-Version': '"v1"' } }));
        expect(unsavedNotebook(anna)?.base.get()).toBe('v2');
    });

    it('knows a failed save that had arrived all the same, and goes on from it', () => {
        begin('one').failed();
        begin('two').failed();
        const save = begin('three');
        expect(save.continueFrom('Theirs', 'v2')).toBe(false);
        expect(save.baseVersion()).toBe('v1');
        // Written before the other failed; the file ends its text with a line break
        expect(save.continueFrom('one\n', 'v2')).toBe(true);
        expect(save.baseVersion()).toBe('v2');
        save.succeeded();
        // Only until a save succeeds, and only for this user
        expect(begin('four').continueFrom('one', 'v9')).toBe(false);
        begin('five').failed();
        expect(begin('six', 'v1', notebookKey('bob', 'p1')).continueFrom('five', 'v2')).toBe(false);
    });

    it('is per user, and a reset (sign-out) also drops saves still running', () => {
        begin('one').failed();
        expect(kept(notebookKey('bob', 'p1'))).toBeUndefined();
        const running = begin('two');
        resetNotebookSaves();
        expect(kept()).toBeUndefined();
        running.failed();
        expect(kept()).toBeUndefined();
    });
});
