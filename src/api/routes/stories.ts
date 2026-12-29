import { FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import { nanoid } from 'nanoid';
import { createHash } from 'crypto';
import * as fs from 'fs/promises';
import * as path from 'path';
import matter from 'gray-matter';
import { ZodError } from 'zod';
import { saveUpload } from '../saveUpload';
import { remark } from 'remark';
import { visit } from 'unist-util-visit';
import { StorySchema, StoryFeedItem, FullStory } from '../../schemas/StorySchema';
import { formatPlaceDisplay, type Place } from '../../schemas/PlaceSchema';
import type { SlimPerson } from '../../schemas/PersonSchema';
import type { AppInstance } from '../types';
import { safeChildPath } from '../../core/safePath';
import { contentVersion, ifMatchSatisfied, readVersioned } from '../../core/EditCoordinator';
import { requestUsername, setVersionHeaders, storyKey } from '../versioning';
import { hasRole } from '../middleware/roles';
import { referencedAssets } from '../../core/assetRefs';
import { removeAssetEntries } from '../../core/assetMetaUtils';
import { currentWriteContext, setOperationHint } from '../../core/writeContext';
import { replaceMentions } from '../../core/mentions';
import { PRIVATE_PERSON_ID, PRIVATE_PERSON_NAME, isGuest, guestPrivacyView, redactMentions, visibleFiles, visiblePeople, type PrivacyView } from '../../core/privacy';

/** Strip `.md` from a filename to get the API-facing story id. */
function filenameToId(filename: string): string {
    return filename.endsWith('.md') ? filename.slice(0, -3) : filename;
}

/** Parse @N_xxx and [[N_xxx]] mentions from Markdown body text. */
function extractMentions(content: string): string[] {
    const mentions = new Set<string>();
    remark().use(() => (tree) => {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any -- unist-util-visit node type is untyped
        visit(tree, 'text', (node: any) => {
            const regex = /(@N_[a-zA-Z0-9_-]+)|(\[\[(N_[a-zA-Z0-9_-]+)\]\])/g;
            let match;
            while ((match = regex.exec(node.value)) !== null) {
                const id = match[1] || match[3];
                if (id) mentions.add(id.replace('@', ''));
            }
        });
    }).processSync(content);
    return Array.from(mentions);
}

/** Build a StoryFeedItem from raw story data. */
function toFeedItem(
    id: string,
    metadata: Record<string, unknown>,
    content: string,
    mentions: string[],
    resolvePersonName?: (personId: string) => string,
): StoryFeedItem {
    const people = Array.from(new Set([...((metadata.people as string[] | undefined) ?? []), ...mentions]));
    // Sanitize Milkdown serialization artifacts before processing
    // (Milkdown escapes _ as \_ and encodes spaces as &#x20; in raw markdown)
    const sanitized = content.replace(/&#x20;/g, ' ').replace(/\\_/g, '_');
    // Replace @N_xxx / [[N_xxx]] (escaped or not) with resolved person names (or strip if resolver unavailable)
    const withNames = replaceMentions(sanitized, personId => (resolvePersonName ? resolvePersonName(personId) : ''));
    // Strip markdown formatting to produce plain text
    const bodyText = withNames
        .replace(/<[^>]+>/g, '')                       // HTML tags (e.g. <br />, <p>)
        .replace(/&[a-z]+;|&#\d+;|&#x[0-9a-f]+;/gi, '') // Remaining HTML entities
        .replace(/#{1,6}\s+/g, '')                    // Headings
        .replace(/\*\*([^*]+)\*\*/g, '$1')            // Bold **text**
        .replace(/__([^_]+)__/g, '$1')                // Bold __text__
        .replace(/\*([^*]+)\*/g, '$1')                // Italic *text*
        .replace(/_([^_]+)_/g, '$1')                  // Italic _text_
        .replace(/~~([^~]+)~~/g, '$1')                // Strikethrough
        .replace(/`{1,3}[^`]*`{1,3}/g, '')            // Inline code + code fences
        .replace(/!\[.*?\]\(.*?\)/g, '')               // Images
        .replace(/\[([^\]]+)\]\(.*?\)/g, '$1')        // Links → show text only
        .replace(/^\s*[-*+]\s/gm, '')                  // Unordered list bullets
        .replace(/^\s*\d+\.\s/gm, '')                  // Ordered list numbers
        .replace(/^\s*>\s?/gm, '')                     // Blockquotes
        .replace(/[-_*]{3,}/g, '')                     // Horizontal rules
        .replace(/\n{2,}/g, ' · ')                    // Paragraph breaks → visual separator
        .replace(/\n/g, ' ')                           // Single newlines → space
        .replace(/\s+/g, ' ')
        .trim();
    const excerpt = bodyText.length > 280 ? bodyText.slice(0, 280) : bodyText;
    return {
        id,
        title: metadata.title as string,
        date: metadata.date as string | undefined,
        place: metadata.place as Place | undefined,
        people,
        excerpt,
        firstAsset: (metadata.assets as string[] | undefined)?.[0],
        private: (metadata.private as boolean | undefined) ?? false,
        created_at: metadata.created_at as string | undefined,
        modified_at: metadata.modified_at as string | undefined,
    };
}

/** Build a FullStory response from raw story data. */
function toFullStory(id: string, metadata: Record<string, unknown>, content: string, mentions: string[]): FullStory {
    return { id, metadata: metadata as FullStory['metadata'], content: content.replace(/^\n/, '').trimEnd(), mentions };
}

/** Write a story file to disk and return its parsed FullStory representation and new version. */
async function writeStoryFile(
    id: string,
    metadata: Record<string, unknown>,
    content: string,
    writeFn: (relativePath: string, fileContent: string) => Promise<void>
): Promise<FullStory & { _version: string }> {
    const parsed = StorySchema.parse(metadata);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- gray-matter stringify expects object type incompatible with Zod output
    const fileContent = matter.stringify(content, parsed as any);
    await writeFn(storyKey(id), fileContent);
    const mentions = extractMentions(content);
    return { ...toFullStory(id, parsed, content, mentions), _version: contentVersion(fileContent) };
}

/** Parse a story file as `GET /api/stories/:id` returns it. Throws on invalid frontmatter. */
function parseStory(id: string, raw: string, version: string): FullStory & { _version: string } {
    const { data, content } = matter(raw);
    const metadata = StorySchema.parse(data);
    return { ...toFullStory(id, metadata, content, extractMentions(content)), _version: version };
}

const INVALID_CREATE_KEY = { error: 'create_key must be 16 to 100 letters, digits, - or _', code: 'VALIDATION_ERROR' } as const;
const INVALID_CONTENT = { error: 'content must be a string', code: 'VALIDATION_ERROR' } as const;
const STORY_NOT_FOUND = { error: 'Story not found', code: 'STORY_NOT_FOUND' } as const;

/** A `create_key`: made by the client, once per new story. */
const CREATE_KEY = /^[A-Za-z0-9_-]{16,100}$/;

/**
 * How the id ends of the story `username` makes with `key`. Creating again finds the story by it,
 * also after a restart, whatever its title; another user's key is never the same (§5.5).
 */
function createdIdSuffix(username: string | null, key: string): string {
    return createHash('sha256').update(JSON.stringify([username, key])).digest('base64url').slice(0, 16);
}

/** A story's title for commit messages, else its id. */
function storyTitle(frontmatter: Record<string, unknown>, id: string): string {
    return typeof frontmatter.title === 'string' && frontmatter.title.trim() ? frontmatter.title : id;
}

/** Story frontmatter as a guest sees it: no private people, no files hidden from guests. */
function guestStoryMetadata<M extends { people: string[]; assets: string[] }>(metadata: M, view: PrivacyView): M {
    return { ...metadata, people: visiblePeople(metadata.people, view), assets: visibleFiles(metadata.assets, view) };
}

/** Build a person-name resolver from the in-memory graph. For a guest (`view` given), a
 *  private person is the placeholder name, never their own (§6.14). */
function makePersonNameResolver(
    graphEngine: AppInstance['appServices']['graphEngine'],
    view: PrivacyView | null,
): (id: string) => string {
    const graph = graphEngine.getGraph();
    return (personId: string) => {
        if (personId === PRIVATE_PERSON_ID || view?.people.has(personId)) return PRIVATE_PERSON_NAME;
        const nodeAttrs = graph.hasNode(personId) ? graph.getNodeAttributes(personId) : null;
        const slim = nodeAttrs?.data as SlimPerson | undefined;
        if (!slim?.names?.[0]) return personId;
        const n = slim.names[0];
        return [n.first, n.last].filter(Boolean).join(' ') || personId;
    };
}

/** Answers for a story that wasn't written: refused (`400`), or failed while writing it, so some of
 *  it can be on the disk (`500`): the client must be able to tell the two apart (§5.5). */
function writeFailed(request: FastifyRequest, reply: FastifyReply, error: unknown) {
    if (error instanceof ZodError) {
        return reply.status(400).send({ error: 'Invalid story data', code: 'VALIDATION_ERROR', details: error.message });
    }
    request.log.error({ err: error }, 'Writing a story failed');
    return reply.status(500).send({ error: 'The story could not be written', code: 'WRITE_FAILED' });
}

export async function storiesRoutes(server: FastifyInstance) {
    const { graphEngine, txManager, dataDir, editCoordinator } = (server as AppInstance).appServices;

    /** Write a story (caller holds its file lock), record the writer, update the graph. */
    const writeStory = async (
        id: string, filePath: string, metadata: Record<string, unknown>, content: string, username: string | null,
    ) => {
        // An edit unless the route set another operation (create)
        const hint = currentWriteContext()?.hint
            ?? { kind: 'update_story' as const, subject: typeof metadata.title === 'string' ? metadata.title : id, target: id };
        const story = await writeStoryFile(id, metadata, content,
            (rel, fc) => txManager.writeFile(rel, fc, `story ${id}`, undefined, hint));
        editCoordinator.recordWrite(storyKey(id), story._version, username);
        await graphEngine.applyStoryWriteSideEffects(filePath);
        return story;
    };
    const storiesDir = path.join(dataDir, 'stories');
    const assetsDir = path.join(dataDir, 'assets');

    // Ensure stories directory exists
    await fs.mkdir(storiesDir, { recursive: true });

    /** The id of the story whose id ends with a key's suffix (its title may have changed), if any. */
    const findCreated = async (suffix: string): Promise<string | null> => {
        const file = (await fs.readdir(storiesDir)).find(name => name.endsWith(`-${suffix}.md`));
        return file ? filenameToId(file) : null;
    };
    /** Lock key: held while a story is made or deleted by its create_key. */
    const createdLock = (suffix: string) => `stories/created/${suffix}`;

    // ── GET /api/stories ──────────────────────────────────────────────────

    server.get<{
        Querystring: { limit?: string; offset?: string; sort?: string; personIds?: string; q?: string }
    }>('/api/stories', { config: { guest: true } }, async (request, reply) => {
        const { limit: limitStr, offset: offsetStr, sort, personIds, q } = request.query;

        const limit = limitStr !== undefined ? parseInt(limitStr, 10) : 50;
        const offset = offsetStr !== undefined ? parseInt(offsetStr, 10) : 0;

        if (isNaN(limit) || limit < 0 || limit > 200) {
            return reply.status(400).send({ error: 'limit must be between 0 and 200', code: 'VALIDATION_ERROR' });
        }
        if (isNaN(offset) || offset < 0) {
            return reply.status(400).send({ error: 'offset must be >= 0', code: 'VALIDATION_ERROR' });
        }

        // Read all .md files from the stories directory
        let files: string[];
        try {
            files = (await fs.readdir(storiesDir)).filter(f => f.endsWith('.md'));
        } catch {
            files = [];
        }

        // A guest sees no private story, and public ones without private people (§6.14)
        const view = isGuest(request) ? guestPrivacyView(graphEngine) : null;
        const resolvePersonName = makePersonNameResolver(graphEngine, view);
        let feedItems: StoryFeedItem[] = [];
        for (const file of files) {
            try {
                const raw = await fs.readFile(path.join(storiesDir, file), 'utf8');
                const { data, content: rawContent } = matter(raw);
                const parsed = StorySchema.parse(data);
                if (view && parsed.private) continue;
                const metadata = view ? guestStoryMetadata(parsed, view) : parsed;
                const content = view ? redactMentions(rawContent, view) : rawContent;
                const mentions = view ? visiblePeople(extractMentions(content), view) : extractMentions(content);
                feedItems.push(toFeedItem(filenameToId(file), metadata, content, mentions, resolvePersonName));
            } catch {
                // Skip malformed story files
            }
        }

        // Sort: newest first by default (using date string), then oldest, then alphabetical
        if (sort === 'oldest') {
            feedItems.sort((a, b) => {
                if (!a.date && !b.date) return 0;
                if (!a.date) return 1;  // undated goes last
                if (!b.date) return -1;
                return a.date.localeCompare(b.date);
            });
        } else if (sort === 'alpha') {
            feedItems.sort((a, b) => a.title.localeCompare(b.title));
        } else if (sort === 'created_newest' || sort === 'created_oldest') {
            const dir = sort === 'created_newest' ? -1 : 1;
            feedItems.sort((a, b) => {
                if (!a.created_at && !b.created_at) return 0;
                if (!a.created_at) return 1;   // nulls sort last
                if (!b.created_at) return -1;
                return a.created_at.localeCompare(b.created_at) * dir;
            });
        } else if (sort === 'modified_newest' || sort === 'modified_oldest') {
            const dir = sort === 'modified_newest' ? -1 : 1;
            feedItems.sort((a, b) => {
                if (!a.modified_at && !b.modified_at) return 0;
                if (!a.modified_at) return 1;  // nulls sort last
                if (!b.modified_at) return -1;
                return a.modified_at.localeCompare(b.modified_at) * dir;
            });
        } else {
            // newest (default) — reverse chronological; undated go last
            feedItems.sort((a, b) => (b.date ?? '').localeCompare(a.date ?? ''));
        }

        const filterPersonIds = personIds ? personIds.split(',').filter(Boolean) : [];
        if (filterPersonIds.length > 0) {
            feedItems = feedItems.filter(s =>
                filterPersonIds.every(pid => s.people.includes(pid))
            );
        }

        const searchQ = q?.trim();
        if (searchQ) {
            // Split query into words so "cora fenwick" matches "Cora E Fenwick" (word-based, not
            // contiguous-substring matching). Every word must appear somewhere in the matched field.
            const words = searchQ.toLowerCase().split(/\s+/).filter(Boolean);
            const allWordsIn = (text: string) => words.every(w => text.toLowerCase().includes(w));

            // Also resolve people whose names match the query (to find stories by tagged person).
            // Use searchPeopleIds to avoid the overhead of searching stories + places indexes.
            const matchingPersonIds = await graphEngine.searchService.searchPeopleIds(searchQ, 1000, view?.withPrivatePartner);
            // A guest's search must not find a story through a private person's name,
            // nor through the place of a marriage with one
            if (view) for (const id of view.people) matchingPersonIds.delete(id);

            feedItems = feedItems.filter(s =>
                allWordsIn(s.title) ||
                (s.place != null && allWordsIn(formatPlaceDisplay(s.place))) ||
                allWordsIn(s.excerpt) ||
                (matchingPersonIds.size > 0 && s.people.some(pid => matchingPersonIds.has(pid)))
            );
        }

        const totalCount = feedItems.length;
        return { stories: feedItems.slice(offset, offset + limit), totalCount };
    });

    // ── GET /api/stories/:id ──────────────────────────────────────────────

    server.get<{ Params: { id: string } }>('/api/stories/:id', { config: { guest: true } }, async (request, reply) => {
        const { id } = request.params;
        // null unless `${id}.md` is a single segment inside stories/ (params are URL-decoded)
        const filePath = safeChildPath(storiesDir, `${id}.md`);
        if (!filePath) return reply.status(404).send(STORY_NOT_FOUND);

        try {
            const file = await readVersioned(dataDir, filePath);
            if (!file) return reply.status(404).send(STORY_NOT_FOUND);
            const story = parseStory(id, file.content, file.version);
            if (isGuest(request)) {
                // A private story is not found; a public one loses its private people (§6.14)
                if (story.metadata.private) return reply.status(404).send(STORY_NOT_FOUND);
                const view = guestPrivacyView(graphEngine);
                const content = redactMentions(story.content, view);
                return {
                    ...story,
                    metadata: guestStoryMetadata(story.metadata, view),
                    content,
                    mentions: visiblePeople(extractMentions(content), view),
                };
            }
            setVersionHeaders(reply, file.version);
            return story;
        } catch {
            return reply.status(404).send(STORY_NOT_FOUND);
        }
    });

    // ── POST /api/stories ─────────────────────────────────────────────────

    server.post<{
        Body: {
            title?: string;
            content?: string;
            date?: string;
            place?: string;
            people?: string[];
            tags?: string[];
            assets?: string[];
            private?: boolean;
            /** Makes creating safe to repeat: the story made with this key before is returned (§5.5) */
            create_key?: string;
        }
    }>('/api/stories', async (request, reply) => {
        const body = request.body;

        if (!body.title || typeof body.title !== 'string' || body.title.trim() === '') {
            return reply.status(400).send({ error: 'title is required', code: 'VALIDATION_ERROR' });
        }
        if (body.content !== undefined && typeof body.content !== 'string') return reply.status(400).send(INVALID_CONTENT);

        const createKey = body.create_key;
        if (createKey !== undefined && (typeof createKey !== 'string' || !CREATE_KEY.test(createKey))) {
            return reply.status(400).send(INVALID_CREATE_KEY);
        }

        // Generate a slug-like ID from title + a random part, or one that stands for the key
        const slug = body.title
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, '-')
            .replace(/^-+|-+$/g, '')
            .slice(0, 40);
        const suffix = createKey === undefined ? nanoid(8) : createdIdSuffix(requestUsername(request), createKey);
        const id = `${slug}-${suffix}`;
        const filePath = safeChildPath(storiesDir, `${id}.md`);
        if (!filePath) {
            return reply.status(400).send({ error: 'Invalid story title', code: 'VALIDATION_ERROR' });
        }

        const now = new Date().toISOString();
        const metadata: Record<string, unknown> = {
            title: body.title.trim(),
            ...(body.date !== undefined && { date: body.date }),
            ...(body.place !== undefined && { place: body.place }),
            ...(body.people !== undefined && { people: body.people }),
            ...(body.tags !== undefined && { tags: body.tags }),
            ...(body.private !== undefined && { private: body.private }),
            assets: body.assets ?? [],
            created_at: now,
            modified_at: now,
        };

        const content = body.content ?? '';

        const create = async () => {
            setOperationHint({ kind: 'create_story', subject: String(metadata.title), target: id });
            const story = await editCoordinator.runExclusive(storyKey(id), async () => {
                try {
                    return await writeStory(id, filePath, metadata, content, requestUsername(request));
                } catch (error) {
                    // A full disk can leave part of the file. The id is new, so it is nobody else's
                    if (!(error instanceof ZodError)) await txManager.deleteFile(storyKey(id), `story ${id}`).catch(() => {});
                    throw error;
                }
            });
            setVersionHeaders(reply, story._version);
            return reply.status(201).send(story);
        };

        try {
            if (createKey === undefined) return await create();
            // One at a time per key, so requests that arrive together make one story
            return await editCoordinator.runExclusive(createdLock(suffix), async () => {
                const existingId = await findCreated(suffix);
                const file = existingId && await readVersioned(dataDir, path.join(storiesDir, `${existingId}.md`));
                if (!existingId || !file) return await create();
                setVersionHeaders(reply, file.version);
                return reply.status(200).send(parseStory(existingId, file.content, file.version));
            });
        } catch (error: unknown) {
            return writeFailed(request, reply, error);
        }
    });

    // ── PUT /api/stories/:id ──────────────────────────────────────────────

    server.put<{
        Params: { id: string };
        Body: {
            title?: string;
            content?: string;
            /** null removes the date or place */
            date?: string | null;
            place?: string | null;
            people?: string[];
            tags?: string[];
            assets?: string[];
            private?: boolean;
        }
    }>('/api/stories/:id', async (request, reply) => {
        const { id } = request.params;
        const body = request.body;
        // null unless `${id}.md` is a single segment inside stories/ (params are URL-decoded)
        const filePath = safeChildPath(storiesDir, `${id}.md`);
        if (!filePath) return reply.status(404).send(STORY_NOT_FOUND);

        if (body.content !== undefined && typeof body.content !== 'string') return reply.status(400).send(INVALID_CONTENT);
        // Validate and normalize title if provided
        if (body.title !== undefined) {
            const trimmed = body.title.trim();
            if (!trimmed) {
                return reply.status(400).send({ error: 'Title must not be empty', code: 'VALIDATION_ERROR' });
            }
            body.title = trimmed;
        }

        return editCoordinator.runExclusive(storyKey(id), async () => {
            // Load existing
            const file = await readVersioned(dataDir, filePath);
            if (!file) return reply.status(404).send(STORY_NOT_FOUND);
            let existing: { data: Record<string, unknown>; content: string } | null = null;
            try {
                const parsed = matter(file.content);
                existing = { data: parsed.data as Record<string, unknown>, content: parsed.content };
            } catch { /* invalid frontmatter */ }

            if (!ifMatchSatisfied(request.headers['if-match'], file.version)) {
                let current: (FullStory & { _version: string }) | undefined;
                try { current = parseStory(id, file.content, file.version); } catch { /* invalid frontmatter */ }
                return reply.status(409).send({
                    error: 'This story was changed by someone else since you loaded it',
                    code: 'CONFLICT',
                    current,
                    // Always present, so a client can overwrite even when `current` is missing
                    current_version: file.version,
                    modified_by: editCoordinator.modifiedBy(storyKey(id), file.version),
                    modified_at: typeof existing?.data.modified_at === 'string' ? existing.data.modified_at : null,
                });
            }
            if (!existing) {
                return reply.status(400).send({
                    error: 'The story file has invalid frontmatter',
                    code: 'VALIDATION_ERROR',
                });
            }

            // Merge updates — preserve created_at, bump modified_at
            const metadata: Record<string, unknown> = {
                ...existing.data,
                ...(body.title !== undefined && { title: body.title }),
                ...(body.date !== undefined && { date: body.date }),
                ...(body.place !== undefined && { place: body.place }),
                ...(body.people !== undefined && { people: body.people }),
                ...(body.tags !== undefined && { tags: body.tags }),
                ...(body.assets !== undefined && { assets: body.assets }),
                ...(body.private !== undefined && { private: body.private }),
                modified_at: new Date().toISOString(),
            };
            if (body.date === null) delete metadata.date;
            if (body.place === null) delete metadata.place;
            const content = body.content !== undefined ? body.content : existing.content;

            try {
                const story = await writeStory(id, filePath, metadata, content, requestUsername(request));
                setVersionHeaders(reply, story._version, file.version);
                return reply.status(200).send(story);
            } catch (error: unknown) {
                return writeFailed(request, reply, error);
            }
        });
    });

    // ── DELETE /api/stories/:id ───────────────────────────────────────────

    /** Deletes a story, and for an admin its unused asset files. False when there is none. */
    const deleteStory = (request: FastifyRequest, id: string, filePath: string): Promise<boolean> =>
        editCoordinator.runExclusive(storyKey(id), async () => {
            // Read story before deleting so we know which assets to consider for cleanup.
            let storyAssets: string[] = [];
            try {
                const raw = await fs.readFile(filePath, 'utf8');
                const { data } = matter(raw);
                storyAssets = Array.isArray(data.assets) ? data.assets : [];
                setOperationHint({ kind: 'delete_story', subject: typeof data.title === 'string' && data.title ? data.title : id, target: id });
            } catch {
                return false;
            }

            await fs.unlink(filePath);
            await txManager.removeFile(path.join('stories', `${id}.md`), `story ${id}`);

            // Delete asset files nothing else uses any more. Deleting files is admin-only
            // (§7.3): an editor's story deletion leaves them in the asset library as orphans.
            const deleted: string[] = [];
            if (storyAssets.length > 0 && hasRole(request, 'admin')) {
                const stillUsed = await referencedAssets(graphEngine.getGraph(), storiesDir);
                for (const asset of new Set(storyAssets)) {
                    if (typeof asset !== 'string' || stillUsed.has(asset)) continue;
                    // Asset names come from client-supplied frontmatter; never unlink outside assets/
                    const assetFile = safeChildPath(assetsDir, asset);
                    if (!assetFile) continue;
                    try {
                        await fs.unlink(assetFile);
                    } catch { continue; /* already gone or inaccessible — ignore */ }
                    deleted.push(asset);
                    await txManager.removeFile(path.join('assets', asset), `asset ${asset}`);
                }
            }

            graphEngine.applyStoryDeleteSideEffects(filePath);
            // The story and its files are gone: a failed index cleanup only leaves stale entries
            if (deleted.length > 0) {
                try {
                    await removeAssetEntries(dataDir, deleted, txManager);
                } catch (err) {
                    request.log.error({ err }, 'Could not remove deleted assets from assets.yaml');
                }
            }
            return true;
        });

    server.delete<{ Params: { id: string } }>('/api/stories/:id', async (request, reply) => {
        const { id } = request.params;
        // null unless `${id}.md` is a single segment inside stories/ (params are URL-decoded)
        const filePath = safeChildPath(storiesDir, `${id}.md`);
        if (!filePath || !await deleteStory(request, id, filePath)) return reply.status(404).send(STORY_NOT_FOUND);
        return reply.status(204).send();
    });

    // ── DELETE /api/stories/created/:key ──────────────────────────────────
    // For a client that may have made a story but never got the answer, so has no id (§5.5).

    server.delete<{ Params: { key: string } }>('/api/stories/created/:key', async (request, reply) => {
        const { key } = request.params;
        if (!CREATE_KEY.test(key)) return reply.status(400).send(INVALID_CREATE_KEY);
        const suffix = createdIdSuffix(requestUsername(request), key);
        await editCoordinator.runExclusive(createdLock(suffix), async () => {
            const id = await findCreated(suffix);
            if (id) await deleteStory(request, id, path.join(storiesDir, `${id}.md`));
        });
        return reply.status(204).send();
    });

    // ── DELETE /api/stories/:id/media/:filename ───────────────────────────

    server.delete<{
        Params: { id: string; filename: string };
        Querystring: { permanent?: string };
    }>('/api/stories/:id/media/:filename', {
        // Removing media from a story is an edit; ?permanent=true also deletes the file.
        config: { role: (request) => (request.query as { permanent?: string }).permanent === 'true' ? 'admin' : 'editor' },
    }, async (request, reply) => {
        const { id, filename } = request.params;
        const permanent = request.query.permanent === 'true';
        const filePath = safeChildPath(storiesDir, `${id}.md`);
        if (!filePath) return reply.status(404).send(STORY_NOT_FOUND);
        const assetPath = safeChildPath(assetsDir, filename);
        const assetNotFound = { error: 'Asset not found', code: 'ASSET_NOT_FOUND' };
        if (!assetPath) return reply.status(404).send(assetNotFound);

        return editCoordinator.runExclusive(storyKey(id), async () => {
            const file = await readVersioned(dataDir, filePath);
            if (!file) return reply.status(404).send(STORY_NOT_FOUND);

            const { data: frontmatter, content } = matter(file.content);
            const currentAssets: string[] = Array.isArray(frontmatter.assets) ? frontmatter.assets : [];
            if (!currentAssets.includes(filename)) return reply.status(404).send(assetNotFound);
            setOperationHint({ kind: 'remove_story_media', subject: storyTitle(frontmatter, id), target: id, detail: filename });

            // Remove reference from story frontmatter
            const updatedMetadata = {
                ...frontmatter,
                assets: currentAssets.filter((a: string) => a !== filename),
                modified_at: new Date().toISOString(),
            };

            const story = await writeStory(id, filePath, updatedMetadata, content, requestUsername(request));

            // ?permanent=true: delete the file too, unless a person, event or other story still
            // uses it. This story's own body is left out: the client strips its inline images of
            // the file once this returns. `fileDeleted` tells the client which of the two happened.
            let fileDeleted: boolean | undefined;
            if (permanent) {
                fileDeleted = false;
                if (!(await referencedAssets(graphEngine.getGraph(), storiesDir, [`${id}.md`])).has(filename)) {
                    try {
                        await fs.unlink(assetPath);
                        fileDeleted = true;
                    } catch { /* already gone */ }
                }
                if (fileDeleted) {
                    await txManager.removeFile(path.join('assets', filename), `asset ${filename}`);
                    try {
                        await removeAssetEntries(dataDir, [filename], txManager);
                    } catch (err) {
                        request.log.error({ err }, 'Could not remove a deleted asset from assets.yaml');
                    }
                }
            }

            setVersionHeaders(reply, story._version, file.version);
            return reply.status(200).send(fileDeleted === undefined ? story : { ...story, fileDeleted });
        });
    });

    // ── PUT /api/stories/:id/media ────────────────────────────────────────

    server.put<{ Params: { id: string } }>('/api/stories/:id/media', async (request, reply) => {
        const { id } = request.params;
        // null unless `${id}.md` is a single segment inside stories/ (params are URL-decoded)
        const filePath = safeChildPath(storiesDir, `${id}.md`);
        if (!filePath) return reply.status(404).send(STORY_NOT_FOUND);

        // Verify story exists
        const existing = await readVersioned(dataDir, filePath).catch(() => null);
        if (!existing) return reply.status(404).send(STORY_NOT_FOUND);
        let title = id;
        try {
            title = storyTitle(matter(existing.content).data, id);
        } catch { /* unreadable frontmatter: name the story by its id */ }
        setOperationHint({ kind: 'upload_story_media', subject: title, target: id });

        let data: Awaited<ReturnType<import('fastify').FastifyRequest['file']>> | undefined;
        try {
            // eslint-disable-next-line @typescript-eslint/no-explicit-any -- Fastify multipart plugin adds .file() dynamically
            data = await (request as any).file();
        } catch (err: unknown) {
            if (err instanceof Error && 'code' in err && (err as NodeJS.ErrnoException).code === 'FST_INVALID_MULTIPART_CONTENT_TYPE') {
                return reply.status(400).send({ error: 'Request must be multipart/form-data', code: 'VALIDATION_ERROR' });
            }
            throw err;
        }
        if (!data) {
            return reply.status(400).send({ error: 'No file uploaded', code: 'VALIDATION_ERROR' });
        }

        await fs.mkdir(assetsDir, { recursive: true });

        const ext = path.extname(data.filename) || '.bin';
        const filename = `${nanoid(12)}${ext}`;
        const destPath = path.join(assetsDir, filename);

        await saveUpload(data.file, destPath);
        await txManager.trackFile(path.join('assets', filename), `asset ${filename}`);

        // Update story frontmatter to include the new asset. Re-read the story under its lock:
        // a save made while the file was uploading must not be overwritten.
        return editCoordinator.runExclusive(storyKey(id), async () => {
            const file = await readVersioned(dataDir, filePath);
            if (!file) return reply.status(404).send(STORY_NOT_FOUND);
            const { data: frontmatter, content } = matter(file.content);
            const currentAssets: string[] = Array.isArray(frontmatter.assets) ? frontmatter.assets : [];
            const updatedMetadata = {
                ...frontmatter,
                assets: [...currentAssets, filename],
                modified_at: new Date().toISOString(),
            };

            const story = await writeStory(id, filePath, updatedMetadata, content, requestUsername(request));
            setVersionHeaders(reply, story._version, file.version);
            return reply.status(200).send(story);
        });
    });
}
