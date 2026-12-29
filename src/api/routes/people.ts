import { FastifyInstance } from 'fastify';
import { generatePersonId } from '../../utils/idGenerator';
import * as fs from 'fs/promises';
import * as path from 'path';
import { saveUpload, UploadTooLargeError } from '../saveUpload';
import { Person, PersonSchema, SlimPerson, toSlimPerson } from '../../schemas/PersonSchema';
import { sliceTimeline, type TimelineItem, type PaginatedTimeline } from '../../core/TimelineSlicer';
import { dropPersonNode } from '../../core/GraphLogic';
import type { AppInstance } from '../types';
import { parseSortField, sortPeople } from '../peopleSort';
import { safeChildPath } from '../../core/safePath';
import { removeAssetEntries, upsertAssetEntry, extractExifDate, reverseGeocodeExifGps } from '../../core/assetMetaUtils';
import { storiesUsingAsset } from '../../core/assetRefs';
import { ifMatchSatisfied } from '../../core/EditCoordinator';
import {
    PERSON_FILE_UNREADABLE, loadFullPerson, personBirthYear, personDisplayName, personFilePath, personKey,
    requestUsername, setVersionHeaders,
} from '../versioning';
import { PartnerUnreadableError, alsoChanged, impossibleLink, isLockRetry, partnerUnreadable, withPersonLock, type WriteWithPartners } from '../personWrites';
import { setOperationHint } from '../../core/writeContext';
import { fileHistory, parsePage } from '../../core/GitHistory';
import { RepoChangedError, REPO_RESTORED } from '../../core/TransactionManager';
import { hiddenStoryNodes, isGuest, guestPrivacyView, redactPersonBody, visibleFiles } from '../../core/privacy';

const IMAGE_EXTS = new Set(['.jpg', '.jpeg', '.png', '.gif', '.webp', '.avif', '.heic', '.heif', '.tiff', '.tif', '.svg']);
const ALLOWED_EXTS = new Set([...IMAGE_EXTS, '.pdf', '.txt', '.md']);
const ALLOWED_MIME_PREFIXES = ['image/'];
const ALLOWED_MIMES = new Set(['application/pdf', 'text/plain', 'text/markdown', 'text/x-markdown']);
const isImageFile = (filename: string) => IMAGE_EXTS.has(path.extname(filename).toLowerCase());
const isAllowedFile = (filename: string, mimetype: string) => {
    const ext = path.extname(filename).toLowerCase();
    if (!ALLOWED_EXTS.has(ext)) return false;
    if (IMAGE_EXTS.has(ext)) return ALLOWED_MIME_PREFIXES.some(p => mimetype.startsWith(p));
    return ALLOWED_MIMES.has(mimetype);
};

export async function peopleRoutes(server: FastifyInstance) {
    const { appServices } = server as AppInstance;
    const { graphEngine, txManager, dataDir, editCoordinator } = appServices;

    /** Person as `GET /api/people/:id` returns it (default timeline), for 409 bodies. */
    const personResponse = async (id: string, timeline?: TimelineItem[] | PaginatedTimeline) => {
        const loaded = await loadFullPerson(graphEngine, dataDir, id);
        if (!loaded) return null;
        const graph = graphEngine.getGraph();
        const computed = graph.getNodeAttributes(id)._computed || {
            currentSpouse: null,
            siblings: [],
            children: [],
            allSpouses: []
        };
        return {
            body: {
                ...loaded.slim,
                scrapbook_md: loaded.person.scrapbook_md ?? '',
                _gedcom: loaded.person._gedcom,
                _computed: computed,
                timeline: timeline ?? sliceTimeline(graph, id),
                _version: loaded.version,
            },
            version: loaded.version,
        };
    };

    /** Display name of a person in the graph (for commit messages). */
    const graphName = (id: string) => personDisplayName(graphEngine.getGraph().getNodeAttributes(id).data as SlimPerson);

    server.get<{
        Querystring: { limit?: string; offset?: string; sort?: string; order?: string }
    }>('/api/people', { config: { guest: true } }, async (request, reply) => {
        const { limit: limitStr, offset: offsetStr, sort, order } = request.query;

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

        const graph = graphEngine.getGraph();

        interface PersonListItem {
            id: string;
            names: SlimPerson['names'];
            sex: string;
            birthDate: string | undefined;
            deathDate: string | undefined;
            tags: string[] | undefined;
            assetCount: number;
            primaryAsset: string | undefined;
            last_modified: string | undefined;
        }

        const visible: Array<{ person: SlimPerson; assets: string[]; assetCount: number }> = [];
        // A guest sees no private person, and no file linked to one (§6.14)
        const view = isGuest(request) ? guestPrivacyView(graphEngine) : null;

        graph.forEachNode((nodeId, attributes) => {
            if (attributes.type === 'person') {
                if (view?.people.has(nodeId)) return;
                const person = attributes.data as SlimPerson;
                const assets = (view ? visibleFiles(person.assets, view) : person.assets) ?? [];
                visible.push({ person, assets, assetCount: assets.length });
            }
        });

        const totalCount = visible.length;
        const paginatedPeople = sortPeople(visible, parseSortField(sort), order === 'asc' ? 'asc' : 'desc')
            .slice(offset, offset + limit)
            .map(({ person: p, assets, assetCount }): PersonListItem => ({
                id: p.id,
                names: p.names,
                sex: p.sex,
                birthDate: p.events?.find(e => e.type === 'birth')?.date,
                deathDate: p.events?.find(e => e.type === 'death')?.date,
                tags: p.tags,
                assetCount,
                primaryAsset: assets.find(isImageFile),
                last_modified: p.last_modified,
            }));

        return {
            people: paginatedPeople,
            totalCount
        };
    });

    server.get<{
        Params: { id: string },
        Querystring: { timeline_limit?: string; timeline_offset?: string }
    }>('/api/people/:id', { config: { guest: true } }, async (request, reply) => {
        const { id } = request.params;
        const { timeline_limit: limitStr, timeline_offset: offsetStr } = request.query;
        const graph = graphEngine.getGraph();
        // A guest gets a private person's 404 exactly as for an unknown id (§6.14)
        const view = isGuest(request) ? guestPrivacyView(graphEngine) : null;
        const hiddenStories = view ? hiddenStoryNodes(view) : undefined;

        if (!graph.hasNode(id) || view?.people.has(id)) {
            return reply.status(404).send({
                error: 'Person not found',
                code: 'PERSON_NOT_FOUND'
            });
        }

        let timeline: TimelineItem[] | PaginatedTimeline;
        if (limitStr !== undefined || offsetStr !== undefined) {
            const limit = limitStr ? parseInt(limitStr, 10) : 50;
            const offset = offsetStr ? parseInt(offsetStr, 10) : 0;

            if (isNaN(limit) || limit < 0 || limit > 200) {
                return reply.status(400).send({
                    error: 'timeline_limit must be between 0 and 200',
                    code: 'VALIDATION_ERROR'
                });
            }
            if (isNaN(offset) || offset < 0) {
                return reply.status(400).send({
                    error: 'timeline_offset must be >= 0',
                    code: 'VALIDATION_ERROR'
                });
            }

            timeline = sliceTimeline(graph, id, { limit, offset }, hiddenStories);
        } else {
            timeline = sliceTimeline(graph, id, undefined, hiddenStories);
        }

        const response = await personResponse(id, timeline);
        if (!response) {
            return reply.status(404).send({ error: 'Person not found', code: 'PERSON_NOT_FOUND' });
        }
        if (response.version) setVersionHeaders(reply, response.version);
        return view ? redactPersonBody(response.body, view) : response.body;
    });

    server.post<{
        Body: Partial<Person>
    }>('/api/people', async (request, reply) => {
        const body = request.body;

        try {
            if (!body.names || body.names.length === 0) {
                return reply.status(400).send({
                    error: 'Names array is required',
                    code: 'VALIDATION_ERROR'
                });
            }

            if (!body.sex || !['M', 'F', 'I', 'U'].includes(body.sex)) {
                return reply.status(400).send({
                    error: 'Invalid sex value',
                    code: 'VALIDATION_ERROR'
                });
            }

            const newPerson: Person = PersonSchema.parse({
                version: '5.0',
                id: generatePersonId({ names: body.names, events: body.events }),
                created: new Date().toISOString(),
                last_modified: new Date().toISOString(),
                names: body.names,
                sex: body.sex,
                tags: body.tags || [],
                relationships: body.relationships || { parents: [] },
                events: body.events || [],
                assets: body.assets || [],
                scrapbook_md: body.scrapbook_md || '',
                _gedcom: body._gedcom,
            });

            const relativePath = personKey(newPerson.id);
            const graph = graphEngine.getGraph();
            const impossible = impossibleLink(graph, null, newPerson);
            if (impossible) return reply.status(400).send({ error: impossible, code: 'VALIDATION_ERROR' });
            graph.addNode(newPerson.id, { type: 'person', data: toSlimPerson(newPerson) });
            graphEngine.registerPersonFile(newPerson.id, path.join(dataDir, relativePath));
            let written: Awaited<ReturnType<WriteWithPartners>>;
            try {
                const year = personBirthYear(newPerson);
                const subject = `${personDisplayName(newPerson)}${year ? ` (${year})` : ''}`;
                written = await withPersonLock(appServices, newPerson.id, write =>
                    write(null, newPerson, requestUsername(request), {
                        kind: 'create_person', subject, target: newPerson.id,
                    }));
            } catch (writeError) {
                // No file was written: take the person back out of the graph
                if (graph.hasNode(newPerson.id)) dropPersonNode(graph, newPerson.id);
                graphEngine.unregisterPersonFile(newPerson.id);
                throw writeError;
            }

            setVersionHeaders(reply, written.version);
            return reply.status(201).send({ ...written.person, _version: written.version, ...alsoChanged(written) });
        } catch (error: unknown) {
            if (error instanceof RepoChangedError) return reply.status(409).send(REPO_RESTORED);
            if (error instanceof PartnerUnreadableError) return reply.status(409).send(partnerUnreadable(error));
            console.error('[API] Error creating person:', error);
            return reply.status(400).send({
                error: 'Invalid person data',
                code: 'VALIDATION_ERROR',
                details: error instanceof Error ? error.message : String(error)
            });
        }
    });

    server.put<{
        Params: { id: string },
        Body: Partial<Person>
    }>('/api/people/:id', async (request, reply) => {
        const { id } = request.params;
        const patch = request.body;
        const graph = graphEngine.getGraph();

        if (!graph.hasNode(id)) {
            return reply.status(404).send({
                error: 'Person not found',
                code: 'PERSON_NOT_FOUND'
            });
        }

        const relativePath = personKey(id);
        return withPersonLock(appServices, id, async (write) => {
            const loaded = await loadFullPerson(graphEngine, dataDir, id);
            if (!loaded) {
                return reply.status(404).send({ error: 'Person not found', code: 'PERSON_NOT_FOUND' });
            }
            const { person: currentPerson, slim: oldSlim, version: previous } = loaded;

            // An unreadable file (previous null) matches only `If-Match: *`
            if (!ifMatchSatisfied(request.headers['if-match'], previous)) {
                const current = await personResponse(id);
                return reply.status(409).send({
                    error: 'This person was changed by someone else since you loaded it',
                    code: 'CONFLICT',
                    current: current?.body,
                    current_version: previous,
                    modified_by: previous ? editCoordinator.modifiedBy(relativePath, previous) : null,
                    modified_at: currentPerson.last_modified ?? null,
                });
            }
            // Merging over placeholder heavy fields would wipe the notebook and import data
            if (!loaded.heavyLoaded) return reply.status(409).send(PERSON_FILE_UNREADABLE);

            try {
                // Merge the incoming patch with the existing full person, then validate.
                // Strip immutable fields from patch to prevent id/filename mismatches,
                // response-only fields (§5.5) so they never reach the YAML, and `_gedcom`
                // (GEDCOM import data, not user-editable: its schema accepts any content).
                const {
                    id: _pid, created: _pc, version: _pv,
                    _version: _v, _computed: _c, timeline: _t,
                    _gedcom: _g,
                    ...safePatch
                } = patch as Record<string, unknown>;
                // Write the parsed result, not `merged`: unknown fields (top-level or nested)
                // are dropped, string locations coerced and defaults filled, as on read.
                const person: Person = PersonSchema.parse({
                    ...currentPerson,
                    ...safePatch,
                    id,
                    created: currentPerson.created,
                    version: currentPerson.version,
                    last_modified: new Date().toISOString(),
                });

                const impossible = impossibleLink(graph, oldSlim, person);
                if (impossible) return reply.status(400).send({ error: impossible, code: 'VALIDATION_ERROR' });

                const written = await write(oldSlim, person, requestUsername(request));
                setVersionHeaders(reply, written.version, previous);
                return { ...written.person, _version: written.version, ...alsoChanged(written) };
            } catch (error: unknown) {
                if (isLockRetry(error)) throw error;
                if (error instanceof RepoChangedError) return reply.status(409).send(REPO_RESTORED);
                if (error instanceof PartnerUnreadableError) return reply.status(409).send(partnerUnreadable(error));
                console.error('[API] Error updating person:', error);
                return reply.status(400).send({
                    error: 'Invalid person data',
                    code: 'VALIDATION_ERROR',
                    details: error instanceof Error ? error.message : String(error)
                });
            }
        });
    });

    // GET /api/people/:id/history — commits that changed this person's file (§7.2)
    server.get<{
        Params: { id: string },
        Querystring: { limit?: string; offset?: string }
    }>('/api/people/:id/history', async (request, reply) => {
        const { id } = request.params;
        if (!graphEngine.getGraph().hasNode(id)) {
            return reply.status(404).send({ error: 'Person not found', code: 'PERSON_NOT_FOUND' });
        }
        const page = parsePage(request.query);
        if (!page) return reply.status(400).send({ error: 'Invalid limit or offset', code: 'VALIDATION_ERROR' });
        // Git paths use forward slashes
        const filePath = personFilePath(graphEngine, dataDir, id).split(path.sep).join('/');
        return fileHistory(dataDir, filePath, page.limit, page.offset);
    });

    // DELETE /api/people/:id — remove a person and their assets
    server.delete<{
        Params: { id: string }
    }>('/api/people/:id', { config: { role: 'admin' } }, async (request, reply) => {
        const { id } = request.params;
        const graph = graphEngine.getGraph();

        // IDs come from people/*.yaml, which can be hand-edited, and are used as file
        // and directory names below, so they must be a single path segment.
        const fullPath = safeChildPath(path.join(dataDir, 'people'), `${id}.yaml`);
        const personAssetsDir = safeChildPath(path.join(dataDir, 'assets'), id);
        if (!fullPath || !personAssetsDir || !graph.hasNode(id)) {
            return reply.status(404).send({
                error: 'Person not found',
                code: 'PERSON_NOT_FOUND',
            });
        }

        setOperationHint({ kind: 'delete_person', subject: graphName(id), target: id });

        // Remove the YAML file and stage the deletion in git (in one step: refused, before
        // anything is removed, if a full restore ran since this request started)
        const relativePath = path.join('people', `${id}.yaml`);
        // Under the person's lock: a save under way, of a partner's too, would write the file again
        return editCoordinator.runExclusive(personKey(id), async () => {
            try {
                await txManager.deleteFile(relativePath, id);
            } catch (error: unknown) {
                if (error instanceof RepoChangedError) return reply.status(409).send(REPO_RESTORED);
                throw error;
            }

            // Remove person's assets directory if it exists
            try {
                await fs.rm(personAssetsDir, { recursive: true, force: true });
            } catch {
                // May not exist
            }

            // Remove from graph (drops edges + search index)
            if (graph.hasNode(id)) {
                dropPersonNode(graph, id);
                graphEngine.searchService.removePerson(id);
                graphEngine.emit('graph-updated');
            }

            return { ok: true };
        });
    });

    server.put<{
        Params: { id: string }
    }>('/api/people/:id/media', async (request, reply) => {
        const { id } = request.params;
        const graph = graphEngine.getGraph();

        if (!graph.hasNode(id)) {
            return reply.status(404).send({
                error: 'Person not found',
                code: 'PERSON_NOT_FOUND'
            });
        }

        setOperationHint({ kind: 'upload_media', subject: graphName(id), target: id });

        try {
            const data = await request.file();

            if (!data) {
                return reply.status(400).send({
                    error: 'No file provided',
                    code: 'MISSING_FILE'
                });
            }

            if (!isAllowedFile(data.filename, data.mimetype)) {
                data.file.resume(); // drain stream to avoid hanging connection
                return reply.status(415).send({
                    error: 'File type not allowed. Supported types: images, PDF, TXT, MD.',
                    code: 'UNSUPPORTED_FILE_TYPE'
                });
            }

            const ext = path.extname(data.filename).toLowerCase();
            const rawBase = path.basename(data.filename, path.extname(data.filename)).replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 100);
            const baseName = rawBase || 'upload';

            const assetsDir = path.join(dataDir, 'assets');
            await fs.mkdir(assetsDir, { recursive: true });

            // Find a unique filename — keep original, add -1, -2, … only on conflict
            let uniqueFilename = `${baseName}${ext}`;
            let counter = 1;
            while (true) {
                try {
                    await fs.access(path.join(assetsDir, uniqueFilename));
                    // File exists — try next suffix
                    uniqueFilename = `${baseName}-${counter}${ext}`;
                    counter++;
                } catch {
                    break; // File doesn't exist — name is available
                }
            }

            const filepath = path.join(assetsDir, uniqueFilename);
            await saveUpload(data.file, filepath);

            await txManager.trackFile(path.join('assets', uniqueFilename), `asset ${uniqueFilename}`);

            // Seed assets.yaml with created_at + EXIF capture date + GPS location (best-effort, never blocks upload)
            const now = new Date().toISOString();
            const { geocodingService } = (server as AppInstance).appServices;
            const [exifDate, exifGps] = await Promise.all([
                extractExifDate(filepath),
                reverseGeocodeExifGps(filepath, geocodingService),
            ]);
            await upsertAssetEntry(dataDir, uniqueFilename, {
                created_at: now,
                ...(exifDate && { date: exifDate }),
                ...(exifGps && { location: exifGps }),
            }, txManager);

            // Read the person only now, under its lock: the upload may have taken a while
            const written = await withPersonLock(appServices, id, async (write) => {
                const loaded = await loadFullPerson(graphEngine, dataDir, id);
                if (!loaded) return null;
                if (!loaded.heavyLoaded) return 'unreadable' as const;
                const fullPerson = { ...loaded.person, assets: [...loaded.person.assets] };
                if (!fullPerson.assets.includes(uniqueFilename)) {
                    fullPerson.assets.push(uniqueFilename);
                }
                fullPerson.last_modified = new Date().toISOString();
                const { version } = await write(loaded.slim, fullPerson, requestUsername(request));
                return { fullPerson, version, previous: loaded.version };
            });
            if (!written) {
                return reply.status(404).send({ error: 'Person not found', code: 'PERSON_NOT_FOUND' });
            }
            if (written === 'unreadable') return reply.status(409).send(PERSON_FILE_UNREADABLE);

            setVersionHeaders(reply, written.version, written.previous);
            return {
                filename: uniqueFilename,
                assets: written.fullPerson.assets,
                _version: written.version,
            };
        } catch (error: unknown) {
            if (error instanceof Error && 'code' in error && (error as NodeJS.ErrnoException).code === 'FST_INVALID_MULTIPART_CONTENT_TYPE') {
                return reply.status(400).send({
                    error: 'No file provided',
                    code: 'MISSING_FILE'
                });
            }

            if (error instanceof UploadTooLargeError) throw error;
            console.error('[API] Error uploading media:', error);
            return reply.status(500).send({
                error: 'Failed to upload media',
                code: 'UPLOAD_ERROR',
                details: error instanceof Error ? error.message : String(error)
            });
        }
    });

    server.delete<{
        Params: { id: string; filename: string };
        Querystring: { permanent?: string };
    }>('/api/people/:id/media/:filename', {
        // Unlinking is an edit; ?permanent=true also deletes the file.
        config: { role: (request) => (request.query as { permanent?: string }).permanent === 'true' ? 'admin' : 'editor' },
    }, async (request, reply) => {
        const { id, filename } = request.params;
        const permanent = request.query.permanent === 'true';
        const graph = graphEngine.getGraph();

        if (!graph.hasNode(id)) {
            return reply.status(404).send({
                error: 'Person not found',
                code: 'PERSON_NOT_FOUND'
            });
        }

        // assets[] is client-supplied, so membership alone doesn't make the name safe to unlink
        const assetPath = safeChildPath(path.join(dataDir, 'assets'), filename);
        setOperationHint({ kind: 'delete_media', subject: graphName(id), target: id });

        // Unlink from person.assets[] and persist
        const unlinked = await withPersonLock(appServices, id, async (write) => {
            const loaded = await loadFullPerson(graphEngine, dataDir, id);
            if (!loaded || !assetPath || !loaded.person.assets.includes(filename)) return null;
            if (!loaded.heavyLoaded) return 'unreadable' as const;
            const fullPerson: Person = {
                ...loaded.person,
                assets: loaded.person.assets.filter(a => a !== filename),
                last_modified: new Date().toISOString(),
            };
            const { version } = await write(loaded.slim, fullPerson, requestUsername(request));
            return { version, previous: loaded.version };
        });
        if (unlinked === 'unreadable') return reply.status(409).send(PERSON_FILE_UNREADABLE);
        if (!unlinked || !assetPath) {
            return reply.status(404).send({
                error: 'Asset not found',
                code: 'ASSET_NOT_FOUND'
            });
        }
        setVersionHeaders(reply, unlinked.version, unlinked.previous);

        if (!permanent) {
            return reply.status(204).send();
        }

        // ?permanent=true: also delete the file from disk if no other references remain.
        // Check other persons (excluding this one, already unlinked above)
        const otherPersonRefs: string[] = [];
        const otherEventRefs: string[] = [];
        graph.forEachNode((_nodeId, attrs) => {
            if (attrs.type !== 'person') return;
            const person = attrs.data as SlimPerson;
            if (person.id === id) return; // already unlinked
            if (person.assets.includes(filename)) {
                otherPersonRefs.push(person.id);
            }
            for (const event of person.events) {
                if (event.assets.includes(filename)) {
                    otherEventRefs.push(person.id);
                }
            }
        });

        // Check stories: frontmatter `assets` and inline images in the body (§7.3)
        const storyRefs = await storiesUsingAsset(path.join(dataDir, 'stories'), filename);

        const hasOtherRefs = otherPersonRefs.length > 0 || otherEventRefs.length > 0 || storyRefs.length > 0;

        if (hasOtherRefs) {
            // Still referenced elsewhere — unlink succeeded but file not deleted
            return reply.status(200).send({
                fileDeleted: false,
                referencedBy: { people: otherPersonRefs, events: otherEventRefs, stories: storyRefs },
            });
        }

        // No other references — delete the file and clean up assets.yaml
        try {
            await fs.unlink(assetPath);
            await txManager.removeFile(path.join('assets', filename), `asset ${filename}`);
        } catch {
            return reply.status(200).send({ fileDeleted: false });
        }

        // The file is gone: a failed index cleanup only leaves a stale entry
        try {
            await removeAssetEntries(dataDir, [filename], txManager);
        } catch (err) {
            request.log.error({ err }, 'Could not remove a deleted asset from assets.yaml');
        }

        return reply.status(200).send({ fileDeleted: true });
    });

    // ── DELETE /api/people/:id/assets/link/:filename ─────────────────────────
    // Explicit unlink: removes from person.assets[] AND person.events[].assets[].
    // Does NOT delete the file from disk. Returns 204.

    server.delete<{
        Params: { id: string; filename: string }
    }>('/api/people/:id/assets/link/:filename', async (request, reply) => {
        const { id, filename } = request.params;
        const graph = graphEngine.getGraph();

        if (!graph.hasNode(id)) {
            return reply.status(404).send({ error: 'Person not found', code: 'PERSON_NOT_FOUND' });
        }

        setOperationHint({ kind: 'unlink_asset', subject: graphName(id), target: id, detail: filename });

        const result = await withPersonLock(appServices, id, async (write) => {
            const loaded = await loadFullPerson(graphEngine, dataDir, id);
            if (!loaded) return null;
            const current = loaded.person;
            const inPersonAssets = current.assets.includes(filename);
            const inEventAssets = current.events.some(e => e.assets.includes(filename));
            if (!inPersonAssets && !inEventAssets) return null;
            if (!loaded.heavyLoaded) return 'unreadable' as const;

            const fullPerson: Person = {
                ...current,
                assets: current.assets.filter(a => a !== filename),
                events: current.events.map(e => ({
                    ...e,
                    assets: e.assets.filter(a => a !== filename),
                })),
                last_modified: new Date().toISOString(),
            };
            const { version } = await write(loaded.slim, fullPerson, requestUsername(request));
            return { version, previous: loaded.version };
        });

        if (!result) {
            return reply.status(404).send({ error: 'Asset not linked to this person', code: 'ASSET_NOT_FOUND' });
        }
        if (result === 'unreadable') return reply.status(409).send(PERSON_FILE_UNREADABLE);
        setVersionHeaders(reply, result.version, result.previous);
        return reply.status(204).send();
    });
}
