// Mentions in raw Markdown, escaped or not (src/core/mentions.ts).
import { describe, it, expect } from 'vitest';
import { replaceMentions, stripMentions, unescapeMentionId } from '../../src/core/mentions';

const ID = 'N_bob-smith-1901-x-bb_bb';

describe('mentions', () => {
    it('finds plain and escaped mentions of both forms', () => {
        const seen: Array<[string, string]> = [];
        replaceMentions(
            `@${ID}, [[${ID}]], @N\\_bob-smith-1901-x-bb\\_bb, [[N\\_bob-smith-1901-x-bb\\_bb]] and \\[\\[N\\_bob-smith-1901-x-bb\\_bb\\]\\].`,
            (id, form) => { seen.push([id, form]); return null; },
        );
        expect(seen).toEqual([[ID, 'at'], [ID, 'bracket'], [ID, 'at'], [ID, 'bracket'], [ID, 'bracket']]);
    });

    it('keeps a mention when the replacer returns null and swaps it otherwise', () => {
        const text = 'See @N\\_a-1 and [[N_b-2]].';
        expect(replaceMentions(text, () => null)).toBe(text);
        expect(replaceMentions(text, (id, form) => (form === 'at' ? `<${id}>` : `{${id}}`))).toBe('See <N_a-1> and {N_b-2}.');
    });

    it('strips mentions so ids cannot be searched', () => {
        expect(stripMentions('Met @N\\_bob-1901 and [[N_carl-1870]].').trim()).toBe('Met   and  .'.trim());
        expect(stripMentions('Met @N\\_bob-1901.')).not.toMatch(/bob|1901/);
    });

    it('unescapes ids', () => {
        expect(unescapeMentionId('N\\_a\\_b')).toBe('N_a_b');
    });
});
