import { FastifyInstance } from 'fastify';
import type { AppInstance } from '../types';
import type { SlimPerson } from '../../schemas/PersonSchema';
import { PRIVATE_PERSON_NAME, hiddenStoryNodes, isGuest, guestPrivacyView, visibleFiles, visiblePeople } from '../../core/privacy';

export async function searchRoutes(server: FastifyInstance) {
    const { graphEngine, geocodingService } = (server as AppInstance).appServices;

    server.get<{
        Querystring: { q?: string; limit?: string; offset?: string }
    }>('/api/search', { config: { guest: true } }, async (request, reply) => {
        const { q, limit: limitStr, offset: offsetStr } = request.query;

        if (!q) {
            return reply.status(400).send({
                error: 'Query parameter "q" is required',
                code: 'MISSING_QUERY'
            });
        }

        const limit = limitStr ? parseInt(limitStr, 10) : 50;
        const offset = offsetStr ? parseInt(offsetStr, 10) : 0;

        if (isNaN(limit) || limit < 0 || limit > 200) {
            return reply.status(400).send({
                error: 'limit must be between 0 and 200',
                code: 'VALIDATION_ERROR'
            });
        }

        if (isNaN(offset) || offset < 0) {
            return reply.status(400).send({
                error: 'offset must be >= 0',
                code: 'VALIDATION_ERROR'
            });
        }

        try {
            // Enrich person results with slim person data from the graph
            const graph = graphEngine.getGraph();
            // A guest finds no private person or story, nor files linked to them (§6.14)
            const view = isGuest(request) ? guestPrivacyView(graphEngine) : null;
            const results = await graphEngine.searchService.search(q, {
                limit, offset,
                ...(view && { exclude: { people: view.people, stories: hiddenStoryNodes(view), couplePlacesOf: view.withPrivatePartner } }),
            });
            const files = (list: string[] | undefined) => (view ? visibleFiles(list, view) : list ?? []);

            // Helper to resolve @N_xxx IDs to display names for excerpts
            const resolvePersonName = (personId: string): string => {
                if (view?.people.has(personId)) return PRIVATE_PERSON_NAME;
                const nodeAttrs = graph.hasNode(personId) ? graph.getNodeAttributes(personId) : null;
                const slim = nodeAttrs?.data as SlimPerson | undefined;
                if (!slim?.names?.[0]) return personId;
                const n = slim.names[0];
                return [n.first, n.last].filter(Boolean).join(' ') || personId;
            };
            const enrichedPeople = results.people.map((p) => {
                const nodeAttrs = graph.hasNode(p.id) ? graph.getNodeAttributes(p.id) : null;
                const slim = nodeAttrs?.data as SlimPerson | undefined;
                if (!slim) {
                    return {
                        id: p.id,
                        names: [{ first: p.name }],
                        sex: 'U',
                        tags: [] as string[],
                        assetCount: 0,
                        primaryAsset: undefined as string | undefined,
                        last_modified: ''
                    };
                }
                return {
                    id: slim.id,
                    names: slim.names,
                    sex: slim.sex,
                    // As written, like GET /api/people
                    birthDate: slim.events?.find((e: { type: string }) => e.type === 'birth')?.date as string | undefined,
                    deathDate: slim.events?.find((e: { type: string }) => e.type === 'death')?.date as string | undefined,
                    tags: slim.tags ?? [],
                    assetCount: files(slim.assets).length,
                    primaryAsset: files(slim.assets)[0] as string | undefined,
                    last_modified: slim.last_modified ?? ''
                };
            });

            // Enrich story results with full StoryFeedItem data from the graph.
            // Story graph node IDs are filenames (e.g. "my-story-abc.md"),
            // but the API-facing story id strips .md.
            const enrichedStories = results.stories.map((s) => {
                // s.id from FlexSearch = the original story.id = filename (with .md)
                const nodeAttrs = graph.hasNode(s.id) ? graph.getNodeAttributes(s.id) : null;
                // API-facing id = strip .md
                const apiId = s.id.endsWith('.md') ? s.id.slice(0, -3) : s.id;
                const storyData = nodeAttrs?.data as Record<string, unknown> | undefined;
                if (!storyData) {
                    return { id: apiId, title: s.name, people: [] as string[], private: false, excerpt: s.snippet ?? '' };
                }
                const raw: string = (storyData.content as string) ?? '';
                const metadata = storyData.metadata as Record<string, unknown> | undefined;
                const mentions = storyData.mentions as string[] | undefined;
                // Sanitize Milkdown serialization artifacts (mirrors toFeedItem logic)
                const content = raw.replace(/&#x20;/g, ' ').replace(/\\_/g, '_');
                const bodyText = content
                    .replace(/@N_[a-zA-Z0-9_-]+/g, (match) => resolvePersonName(match.slice(1)))
                    .replace(/\[\[N_[a-zA-Z0-9_-]+\]\]/g, (match) => resolvePersonName(match.slice(2, -2)))
                    .replace(/<[^>]+>/g, '')
                    .replace(/&[a-z]+;|&#\d+;|&#x[0-9a-f]+;/gi, '')
                    .replace(/\s+/g, ' ')
                    .trim();
                return {
                    id: apiId,
                    title: (metadata?.title as string) ?? s.name,
                    date: metadata?.date as string | undefined,
                    place: metadata?.place,
                    people: ((ids: string[]) => (view ? visiblePeople(ids, view) : ids))(Array.from(new Set([
                        ...((metadata?.people as string[] | undefined) ?? []),
                        ...(mentions ?? [])
                    ])) as string[]),
                    excerpt: bodyText.length > 280 ? bodyText.slice(0, 280) : bodyText,
                    firstAsset: files(metadata?.assets as string[] | undefined)[0],
                    private: (metadata?.private as boolean | undefined) ?? false,
                };
            });

            return {
                ...results,
                people: enrichedPeople,
                stories: enrichedStories,
            };
        } catch (error: unknown) {
            console.error('[API] Search error:', error);
            return reply.status(500).send({
                error: 'Search failed',
                code: 'SEARCH_ERROR',
                details: error instanceof Error ? error.message : String(error)
            });
        }
    });

    // GET /api/places/search?q=
    server.get<{ Querystring: { q?: string } }>('/api/places/search', async (request, reply) => {
        const { q } = request.query;
        if (!q || q.trim().length < 2) {
            return reply.status(400).send({
                error: 'Query parameter "q" must be at least 2 characters',
                code: 'VALIDATION_ERROR'
            });
        }
        const results = await geocodingService.search(q.trim(), 5);
        return results;
    });

    // POST /api/places/resolve
    // A lookup that writes nothing: readable by viewers.
    server.post<{ Body: { name?: string } }>('/api/places/resolve', { config: { role: 'viewer' } }, async (request, reply) => {
        const { name } = request.body ?? {};
        if (!name || !name.trim()) {
            return reply.status(400).send({
                error: 'Request body must include "name"',
                code: 'VALIDATION_ERROR'
            });
        }
        const result = await geocodingService.resolve(name.trim());
        return result;
    });
}
