// Where an asset file is still used: people, their events, and stories (SPECIFICATION.md §7.3).
import * as fs from 'fs/promises';
import * as path from 'path';
import matter from 'gray-matter';
import type Graph from 'graphology';
import type { SlimPerson } from '../schemas/PersonSchema';

// Site-relative link destinations only: `/assets/<name>` with no host in front.
// <…> holds a destination with spaces; a bare one may escape characters (\( \)) and
// hold balanced parentheses.
const ANGLE_DEST = String.raw`<\/assets\/([^>\n]+)>`;
const BARE_DEST = String.raw`\/assets\/((?:\\.|\([^\s()]*\)|[^\s()\\<>])+)`;
// ![caption](dest "title") and [text](dest)
const MD_INLINE = new RegExp(String.raw`\]\(\s*(?:${ANGLE_DEST}|${BARE_DEST})`, 'g');
// [label]: dest
const MD_REFDEF = new RegExp(String.raw`^ {0,3}\[[^\]\n]+\]:[ \t]*(?:${ANGLE_DEST}|${BARE_DEST})`, 'gm');
// <img src="/assets/name"> (either quote)
const HTML_SRC = /<img\b[^>]*?\bsrc\s*=\s*(?:"\/assets\/([^"]+)"|'\/assets\/([^']+)')/gi;

// The filename a link destination names: unescaped, decoded, without query or fragment
function destinationName(raw: string): string {
    const unescaped = raw.replace(/\\(.)/g, '$1').replace(/[?#].*$/, '');
    try { return decodeURIComponent(unescaped); } catch { return unescaped; }
}

/** Asset filenames a story body shows or links to through site-relative `/assets/` paths. */
export function inlineAssetNames(body: string): string[] {
    const names: string[] = [];
    for (const pattern of [MD_INLINE, MD_REFDEF, HTML_SRC]) {
        for (const match of body.matchAll(pattern)) {
            const raw = match[1] ?? match[2];
            if (raw) names.push(destinationName(raw));
        }
    }
    return names;
}

// An image in Markdown (with optional title) or an <img> tag, plus a line break after it
const MD_IMAGE = new RegExp(String.raw`!\[[^\]]*\]\(\s*(?:${ANGLE_DEST}|${BARE_DEST})(?:\s+(?:"[^"]*"|'[^']*'))?\s*\)\n?`, 'g');
const HTML_IMAGE = /<img\b[^>]*?\bsrc\s*=\s*(?:"\/assets\/([^"]+)"|'\/assets\/([^']+)')[^>]*>\n?/gi;

/** The body without its images of `filename`; returned unchanged when it shows none. */
export function removeInlineAsset(body: string, filename: string): string {
    let removed = false;
    const strip = (match: string, angle?: string, bare?: string) => {
        const raw = angle ?? bare;
        if (raw && destinationName(raw) === filename) { removed = true; return ''; }
        return match;
    };
    const stripped = body.replace(MD_IMAGE, strip).replace(HTML_IMAGE, strip);
    return removed ? stripped.replace(/\n{3,}/g, '\n\n').trim() : body;
}

async function readStories(storiesDir: string, excluded: Set<string>): Promise<Array<{ file: string; data: Record<string, unknown>; content: string }>> {
    const stories: Array<{ file: string; data: Record<string, unknown>; content: string }> = [];
    let files: string[];
    try {
        files = (await fs.readdir(storiesDir)).filter(f => f.endsWith('.md') && !excluded.has(f));
    } catch {
        return stories; // stories dir missing
    }
    for (const file of files) {
        try {
            const { data, content } = matter(await fs.readFile(path.join(storiesDir, file), 'utf8'));
            stories.push({ file, data, content });
        } catch { /* skip malformed */ }
    }
    return stories;
}

function storyAssetNames(story: { data: Record<string, unknown>; content: string }): string[] {
    const listed = Array.isArray(story.data.assets) ? story.data.assets.filter((a): a is string => typeof a === 'string') : [];
    return [...listed, ...inlineAssetNames(story.content)];
}

/**
 * Asset filenames used by any person (`assets[]` or an event's `assets[]`) or by any
 * story, through its frontmatter `assets` or an inline `/assets/<name>` reference in its
 * body, other than the story files named in `excludeStoryFiles`.
 */
export async function referencedAssets(
    graph: Graph,
    storiesDir: string,
    excludeStoryFiles: string[] = [],
): Promise<Set<string>> {
    const used = new Set<string>();
    const add = (list: unknown) => {
        if (!Array.isArray(list)) return;
        for (const a of list) if (typeof a === 'string') used.add(a);
    };

    graph.forEachNode((_nodeId, attrs) => {
        if (attrs?.type !== 'person') return;
        const person = attrs.data as SlimPerson | undefined;
        add(person?.assets);
        for (const event of person?.events ?? []) add(event.assets);
    });

    for (const story of await readStories(storiesDir, new Set(excludeStoryFiles))) {
        add(storyAssetNames(story));
    }

    return used;
}

/** Ids of the stories that use `filename`, in their frontmatter `assets` or inline in their body. */
export async function storiesUsingAsset(storiesDir: string, filename: string): Promise<string[]> {
    return (await readStories(storiesDir, new Set()))
        .filter(story => storyAssetNames(story).includes(filename))
        .map(story => story.file.slice(0, -3));
}
