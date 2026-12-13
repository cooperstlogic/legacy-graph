// src/core/mentions.ts — person mentions in Markdown (SPECIFICATION.md §3.3 Stories, §6.14)
//
// A mention is `@N_…` or `[[N_…]]`. The Milkdown editor saves Markdown escaped, so the same
// mention may be stored as `@N\_…` (and a bracketed one as `\[\[N\_…\]\]`). Everything that
// reads mentions out of raw Markdown — redaction for guests, search indexing, story
// excerpts — must treat both spellings alike, or an escaped mention slips past it.

/** A mention id, `_` optionally escaped as `\_`. */
const ID = String.raw`N\\?_(?:[a-zA-Z0-9-]|\\?_)+`;
const MENTION_SOURCE = String.raw`@(${ID})|\\?\[\\?\[(${ID})\\?\]\\?\]`;

export type MentionForm = 'at' | 'bracket';

/** The person id a raw (possibly escaped) mention id names. */
export function unescapeMentionId(raw: string): string {
    return raw.replace(/\\_/g, '_');
}

/**
 * Replace every mention in `text`, escaped or not. `replacer` gets the person id (unescaped)
 * and the mention's form; returning `null` keeps the mention as written.
 */
export function replaceMentions(
    text: string,
    replacer: (id: string, form: MentionForm) => string | null,
): string {
    return text.replace(new RegExp(MENTION_SOURCE, 'g'), (match, at: string | undefined, bracketed: string | undefined) => {
        const replacement = at !== undefined
            ? replacer(unescapeMentionId(at), 'at')
            : replacer(unescapeMentionId(bracketed!), 'bracket');
        return replacement ?? match;
    });
}

/** Text with every mention removed (replaced by a space), so person ids are never searchable. */
export function stripMentions(text: string): string {
    return replaceMentions(text, () => ' ');
}
