// Where an asset file is still used: people, their events, and stories (SPECIFICATION.md §7.3).
import * as fs from 'fs/promises';
import * as path from 'path';
import matter from 'gray-matter';
import type Graph from 'graphology';
import type { SlimPerson } from '../schemas/PersonSchema';

/**
 * Asset filenames used by any person (`assets[]` or an event's `assets[]`) or by any
 * story's frontmatter `assets`, other than the story files named in `excludeStoryFiles`.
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

    const excluded = new Set(excludeStoryFiles);
    try {
        const files = (await fs.readdir(storiesDir)).filter(f => f.endsWith('.md') && !excluded.has(f));
        for (const file of files) {
            try {
                add(matter(await fs.readFile(path.join(storiesDir, file), 'utf8')).data.assets);
            } catch { /* skip malformed */ }
        }
    } catch { /* stories dir missing */ }

    return used;
}
