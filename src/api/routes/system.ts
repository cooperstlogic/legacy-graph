import { FastifyInstance, type FastifyRequest } from 'fastify';
import { verifyToken } from '../middleware/auth';
import git from 'isomorphic-git';
import * as nodeFs from 'fs';
import * as fs from 'fs/promises';
import * as path from 'path';
import * as v8 from 'v8';
import type { AppInstance } from '../types';
import { commitAuthGitignore } from '../../core/authGitignore';
import {
    commitDetail, deleteSnapshot, gitStatus, branchNameClashes, headOid, isValidBranchName, isValidTagName, listCommits, listSnapshots, parsePage,
    resolveBlobAtCommit, resolveCommit,
} from '../../core/GitHistory';
import { loadYaml } from '../../core/yaml';
import { isGuest, guestPrivacyView, visibleFiles } from '../../core/privacy';
import { safeChildPath } from '../../core/safePath';
import { PersonSchema, toSlimPerson, type SlimPerson } from '../../schemas/PersonSchema';
import {
    loadFullPerson, personDisplayName, personFilePath, personKey, requestUsername, setVersionHeaders,
} from '../versioning';
import { withPersonLock } from '../personWrites';
import { dropPersonNode, type Spouse } from '../../core/GraphLogic';
import { canBeSame, isCoupleEvent, type CoupleEvent } from '../../core/coupleEvents';
import { dropImpossibleParents } from '../../core/personLinks';

/** Longest custom commit message accepted by `POST /api/system/commit`. */
const MAX_COMMIT_MESSAGE = 1000;
/** Share of the V8 heap limit above which `GET /api/system/status` sets `heapWarning`. */
const HEAP_WARNING_RATIO = 0.75;
const toMB = (bytes: number) => Math.round((bytes / (1024 * 1024)) * 10) / 10;

export async function systemRoutes(server: FastifyInstance) {
    const services = (server as AppInstance).appServices;
    const { graphEngine, txManager, dataDir } = services;

    /** The tree's size (graph node and edge counts) is shown only with a valid session, or
     *  with auth off: these routes are public, and guests must not learn how much is hidden
     *  from them (§6.14). */
    const maySeeTreeSize = async (request: FastifyRequest): Promise<boolean> => {
        const { authStore } = services;
        if (!authStore) return true;
        await authStore.refresh();
        const token = request.cookies?.token;
        return !!token && verifyToken(authStore.config, token) !== null;
    };
    const treeSize = (stats: { nodeCount: number; edgeCount: number } & Record<string, unknown>, show: boolean) => {
        if (show) return stats;
        const { nodeCount: _nodeCount, edgeCount: _edgeCount, ...rest } = stats;
        return rest;
    };

    server.get('/api/system/hydration/stream', async (request, reply) => {
        const showTreeSize = await maySeeTreeSize(request);
        reply.raw.writeHead(200, {
            'Content-Type': 'text/event-stream',
            'Cache-Control': 'no-cache',
            'Connection': 'keep-alive'
        });

        if (graphEngine.hydrationState === 'ready') {
            const graph = graphEngine.getGraph();
            const data = JSON.stringify(treeSize({
                nodeCount: graph.order,
                edgeCount: graph.size,
                elapsedMs: 0
            }, showTreeSize));
            reply.raw.write(`event: complete\ndata: ${data}\n\n`);
            reply.raw.end();
            return;
        }

        const onProgress = (progress: { phase: string; loaded: number; total: number; percent: number }) => {
            const data = JSON.stringify(progress);
            reply.raw.write(`event: progress\ndata: ${data}\n\n`);
        };

        const onComplete = (stats: { nodeCount: number; edgeCount: number; elapsedMs: number }) => {
            const data = JSON.stringify(treeSize(stats, showTreeSize));
            reply.raw.write(`event: complete\ndata: ${data}\n\n`);
            reply.raw.end();
            cleanup();
        };

        const onError = (err: Error) => {
            const data = JSON.stringify({ message: err.message });
            reply.raw.write(`event: error\ndata: ${data}\n\n`);
            reply.raw.end();
            cleanup();
        };

        const cleanup = () => {
            graphEngine.removeListener('hydration:progress', onProgress);
            graphEngine.removeListener('hydration:complete', onComplete);
            graphEngine.removeListener('hydration:error', onError);
        };

        graphEngine.on('hydration:progress', onProgress);
        graphEngine.on('hydration:complete', onComplete);
        graphEngine.on('hydration:error', onError);

        request.raw.on('close', cleanup);
    });

    server.get('/api/stats', { config: { guest: true } }, async (request) => {
        const graph = graphEngine.getGraph();
        // A guest's counts leave out private people and couples with a private partner (§6.14)
        const hidden = isGuest(request) ? guestPrivacyView(graphEngine).people : null;

        let totalPeople = 0;
        let lastModified = '1970-01-01T00:00:00.000Z';
        const familyPairs = new Set<string>();

        graph.forEachNode((nodeId, attributes) => {
            if (attributes.type === 'person') {
                if (hidden?.has(nodeId)) return;
                totalPeople++;
                const person = attributes.data;
                if (person.last_modified && person.last_modified > lastModified) {
                    lastModified = person.last_modified;
                }

                for (const { id } of (attributes._computed?.allSpouses ?? []) as Spouse[]) {
                    if (!hidden?.has(id)) familyPairs.add([nodeId, id].sort().join(':'));
                }
            }
        });

        if (totalPeople === 0) {
            lastModified = new Date().toISOString();
        }

        return {
            totalPeople: totalPeople,
            totalFamilies: familyPairs.size,
            lastModified: lastModified
        };
    });

    server.get('/api/system/status', async (request) => {
        const graph = graphEngine.getGraph();
        const { heapUsed, heapTotal } = process.memoryUsage();
        const heapLimit = v8.getHeapStatistics().heap_size_limit;
        return treeSize({
            nodeCount: graph.order,
            edgeCount: graph.size,
            hydrationState: graphEngine.hydrationState,
            cacheAge: graphEngine.cacheAge,
            heapUsedMB: toMB(heapUsed),
            heapTotalMB: toMB(heapTotal),
            heapLimitMB: toMB(heapLimit),
            heapWarning: heapUsed / heapLimit > HEAP_WARNING_RATIO,
            hydrationDurationMs: graphEngine.lastHydrationDurationMs,
            cacheHitRatio: graphEngine.lastCacheHitRatio,
        }, await maySeeTreeSize(request));
    });

    // ── Git history & recovery (§7.2) ────────────────────────────────────────

    server.get('/api/system/git-status', async () => {
        const status = await gitStatus(dataDir);
        const pendingFiles = txManager.getPendingLabels();
        return {
            branch: status.branch,
            dirty: status.dirty,
            pendingFiles,
            hasPending: pendingFiles.length > 0,
            lastCommit: status.lastCommit,
        };
    });

    server.post<{ Body: { message?: unknown } | undefined }>('/api/system/commit', async (request, reply) => {
        const message = request.body?.message;
        if (message !== undefined && (typeof message !== 'string' || message.length > MAX_COMMIT_MESSAGE)) {
            return reply.status(400).send({
                error: `message must be a string of at most ${MAX_COMMIT_MESSAGE} characters`,
                code: 'VALIDATION_ERROR',
            });
        }
        const before = await headOid(dataDir);
        await txManager.flush(message);
        const after = await headOid(dataDir);
        if (!after || after === before) return { committed: false, hash: null, timestamp: null };
        const { commit } = await git.readCommit({ fs: nodeFs, dir: dataDir, oid: after });
        return { committed: true, hash: after, timestamp: commit.committer.timestamp * 1000 };
    });

    server.get<{ Querystring: { limit?: string; offset?: string } }>('/api/system/git-log', async (request, reply) => {
        const page = parsePage(request.query);
        if (!page) return reply.status(400).send({ error: 'Invalid limit or offset', code: 'VALIDATION_ERROR' });
        return listCommits(dataDir, page.limit, page.offset);
    });

    server.get<{ Params: { hash: string } }>('/api/system/git-log/:hash', async (request, reply) => {
        const detail = await commitDetail(dataDir, request.params.hash);
        if (!detail) return reply.status(404).send({ error: 'Commit not found', code: 'COMMIT_NOT_FOUND' });
        return detail;
    });

    server.get('/api/system/snapshots', async () => ({ snapshots: await listSnapshots(dataDir) }));

    server.delete<{ Params: { name: string } }>('/api/system/snapshots/:name', { config: { role: 'admin' } }, async (request, reply) => {
        if (!(await deleteSnapshot(dataDir, request.params.name))) {
            return reply.status(404).send({ error: 'Snapshot not found', code: 'SNAPSHOT_NOT_FOUND' });
        }
        return reply.status(204).send();
    });

    server.post<{
        Body: { ref?: unknown; scope?: unknown; personId?: unknown; confirm?: unknown } | undefined
    }>('/api/system/restore', { config: { role: 'admin' } }, async (request, reply) => {
        const { ref, scope, personId, confirm } = request.body ?? {};
        if (confirm !== true) {
            return reply.status(400).send({ error: 'Restoring requires confirm: true', code: 'CONFIRM_REQUIRED' });
        }
        if (typeof ref !== 'string' || ref === '' || (scope !== 'full' && scope !== 'person')
            || (scope === 'person' && (typeof personId !== 'string' || personId === ''))) {
            return reply.status(400).send({
                error: "Body must be { ref, scope: 'full' | 'person', personId (for scope 'person'), confirm: true }",
                code: 'VALIDATION_ERROR',
            });
        }
        const commitOid = await resolveCommit(dataDir, ref, true);
        if (!commitOid) return reply.status(404).send({ error: 'No commit or snapshot of that name', code: 'REF_NOT_FOUND' });
        const shortHash = commitOid.slice(0, 7);

        if (scope === 'full') {
            // Commit what is pending (so it stays in history), then check out the target with
            // no write or commit in between, and rebuild the graph from the restored files.
            await txManager.withRepoLock(async () => {
                await git.checkout({ fs: nodeFs, dir: dataDir, ref: commitOid, force: true });
                graphEngine.hydrateInBackground({ forceFullRebuild: true }).catch(err => {
                    request.log.error({ err }, 'Rebuild after a full restore failed');
                });
            });
            // A commit from before the .gitignore line was committed brings back a .gitignore
            // without it: put it back now, not at the next restart (§7.3). After the lock, not
            // inside it: committing takes the commit lock.
            try {
                await commitAuthGitignore(dataDir, txManager);
            } catch (err) {
                request.log.error({ err }, 'Could not commit .gitignore for _meta/auth.yaml after a restore');
            }
            request.log.info({ ref: commitOid }, 'Restored the repository');
            return { scope: 'full', ref: commitOid, rebuildTriggered: true };
        }

        const id = personId as string;
        // Ids are file names: a single path segment
        if (!safeChildPath(path.join(dataDir, 'people'), `${id}.yaml`)) {
            return reply.status(404).send({ error: 'Person not found', code: 'PERSON_NOT_FOUND' });
        }
        const graph = graphEngine.getGraph();
        const relativePath = graph.hasNode(id) ? personFilePath(graphEngine, dataDir, id) : personKey(id);
        const blobOid = await resolveBlobAtCommit(dataDir, commitOid, relativePath)
            ?? (relativePath !== personKey(id) ? await resolveBlobAtCommit(dataDir, commitOid, personKey(id)) : null);
        if (!blobOid) {
            return reply.status(404).send(graph.hasNode(id)
                ? { error: 'This person did not exist at that commit', code: 'PERSON_NOT_IN_REF' }
                : { error: 'Person not found', code: 'PERSON_NOT_FOUND' });
        }
        const { blob } = await git.readBlob({ fs: nodeFs, dir: dataDir, oid: blobOid });
        const parsed = PersonSchema.safeParse(loadYaml(Buffer.from(blob).toString('utf8')));
        if (!parsed.success || parsed.data.id !== id) {
            return reply.status(422).send({
                error: 'The person file at that commit is not a valid person with this id',
                code: 'RESTORE_INVALID',
            });
        }

        // Marriages and divorces change on the partners' pages too (§5.5 Couple events), but what a
        // partner's own file had at that commit is not theirs to lose
        const partnersThen = new Map<string, CoupleEvent[]>();
        const now = graph.hasNode(id) ? (graph.getNodeAttribute(id, 'data') as SlimPerson).events : [];
        for (const partnerId of new Set(now.filter(isCoupleEvent).map(e => e.partner_id))) {
            if (!graph.hasNode(partnerId)) continue;
            const oid = await resolveBlobAtCommit(dataDir, commitOid, personFilePath(graphEngine, dataDir, partnerId));
            if (!oid) continue;
            const file = await git.readBlob({ fs: nodeFs, dir: dataDir, oid });
            let partner: ReturnType<typeof PersonSchema.safeParse> | undefined;
            try {
                partner = PersonSchema.safeParse(loadYaml(Buffer.from(file.blob).toString('utf8')));
            } catch { /* not YAML at that commit */ }
            if (partner?.success) partnersThen.set(partnerId, partner.data.events.filter(isCoupleEvent).filter(e => e.partner_id === id));
        }
        const hadThen = (partnerId: string, copy: CoupleEvent) =>
            (partnersThen.get(partnerId) ?? []).some(e => e.type === copy.type && (e.id === copy.id || canBeSame(e, copy)));

        const restored = await withPersonLock(services, id, async (write) => {
            const loaded = graph.hasNode(id) ? await loadFullPerson(graphEngine, dataDir, id) : null;
            const added = !loaded;
            if (added) {
                // A deleted person comes back: add the node as POST /api/people does
                graph.addNode(id, { type: 'person', data: toSlimPerson(parsed.data) });
                graphEngine.registerPersonFile(id, path.join(dataDir, relativePath));
            }
            const person = { ...dropImpossibleParents(parsed.data), last_modified: new Date().toISOString() };
            try {
                const { version } = await write(loaded?.slim ?? null, person, requestUsername(request), {
                    kind: 'update_person',
                    subject: `${personDisplayName(person)} (restored from ${shortHash})`,
                    target: id,
                }, hadThen);
                return { version, previous: loaded?.version ?? null };
            } catch (err) {
                if (added && graph.hasNode(id)) {
                    dropPersonNode(graph, id);
                    graphEngine.unregisterPersonFile(id);
                }
                throw err;
            }
        });
        await txManager.flush();
        setVersionHeaders(reply, restored.version, restored.previous);
        return {
            scope: 'person',
            personId: id,
            ref: commitOid,
            hash: await headOid(dataDir),
            rebuildTriggered: false,
            _version: restored.version,
        };
    });

    // Start a branch at HEAD and move HEAD onto it: the way out of detached HEAD after a
    // full restore (§7.2). The working tree does not change.
    server.post<{ Body: { name?: unknown } | undefined }>('/api/system/branch', { config: { role: 'admin' } }, async (request, reply) => {
        const name = request.body?.name;
        if (typeof name !== 'string' || name === '') {
            return reply.status(400).send({ error: 'Body must be { name }', code: 'VALIDATION_ERROR' });
        }
        if (!isValidBranchName(name)) {
            return reply.status(400).send({
                error: 'Branch name must be a valid git branch name (no spaces, "..", or ~^:?*[\\, not HEAD or starting with -)',
                code: 'INVALID_NAME',
            });
        }
        // Pending writes are committed first, so they end up on the new branch
        const result = await txManager.withRepoLock(async () => {
            if (branchNameClashes(await git.listBranches({ fs: nodeFs, dir: dataDir }), name)) return null;
            try {
                await git.branch({ fs: nodeFs, dir: dataDir, ref: name, checkout: true });
            } catch (err) {
                // A clash the check above missed (e.g. a ref only on disk): HEAD has not moved
                const code = (err as { code?: string }).code;
                if (code === 'AlreadyExistsError' || code === 'ENOTDIR' || code === 'EEXIST') return null;
                throw err;
            }
            return { branch: name, hash: await headOid(dataDir) };
        }, { changesWorkingTree: false });
        if (!result) return reply.status(409).send({ error: 'A branch of that name (or one it clashes with) exists', code: 'BRANCH_EXISTS' });
        request.log.info(result, 'Created a branch at HEAD');
        return result;
    });

    server.post('/api/system/rebuild', { config: { role: 'admin' } }, async (_request, reply) => {
        try {
            await graphEngine.hydrate({ forceFullRebuild: true });
            const graph = graphEngine.getGraph();
            return {
                nodeCount: graph.order,
                edgeCount: graph.size,
                timestamp: new Date().toISOString()
            };
        } catch (error: unknown) {
            console.error('[API] Rebuild error:', error);
            return reply.status(500).send({
                error: 'Failed to rebuild graph',
                code: 'REBUILD_ERROR',
                details: error instanceof Error ? error.message : String(error)
            });
        }
    });

    server.get('/api/graph', { config: { guest: true } }, async (request) => {
        const graph = graphEngine.getGraph();
        // A guest's graph has no private person, nor any edge to one (§6.14)
        const view = isGuest(request) ? guestPrivacyView(graphEngine) : null;
        const nodes: Array<{ id: string; label: string; sex: string; birthYear: number | null; deathYear: number | null; birthPlace: string | null; deathPlace: string | null; primaryAsset: string | null }> = [];
        const edgeSet = new Set<string>();
        const edges: Array<{ source: string; target: string; type: 'parent_child' | 'spouse'; status?: string }> = [];

        function extractYear(dateStr: string): number | null {
            const match = dateStr.match(/\b(\d{4})\b/);
            if (!match) return null;
            const yr = parseInt(match[1], 10);
            return yr > 999 && yr < 2200 ? yr : null;
        }

        function extractPlace(event: { location?: string | { name?: string; historicalName?: string } }): string | null {
            const loc = event?.location;
            if (!loc) return null;
            if (typeof loc === 'string') return loc || null;
            return (loc.historicalName ?? loc.name) || null;
        }

        graph.forEachNode((nodeId, attributes) => {
            if (attributes.type !== 'person') return;
            if (view?.people.has(nodeId)) return;
            const p = attributes.data;
            const name = p.names?.[0];
            const label = name ? `${name.first ?? ''} ${name.last ?? ''}`.trim() : nodeId;
            const birthEvent = p.events?.find((e: { type: string }) => e.type === 'birth');
            const deathEvent = p.events?.find((e: { type: string }) => e.type === 'death');

            // Prefer sort_date (always ISO YYYY-MM-DD) over display date
            // which may be in GEDCOM format ("15 JAN 1920" → slice(0,4) = "15 J" → 15).
            const birthYear = birthEvent ? extractYear(birthEvent.sort_date || birthEvent.date || '') : null;
            const deathYear = deathEvent ? extractYear(deathEvent.sort_date || deathEvent.date || '') : null;
            const birthPlace = birthEvent ? extractPlace(birthEvent) : null;
            const deathPlace = deathEvent ? extractPlace(deathEvent) : null;

            nodes.push({
                id: nodeId,
                label,
                sex: p.sex ?? 'U',
                birthYear,
                deathYear,
                birthPlace,
                deathPlace,
                primaryAsset: (view ? visibleFiles(p.assets, view) : p.assets ?? [])[0] ?? null
            });

            // Parent-child edges: child → parent (only emit if both nodes exist in graph)
            const parents: Array<{ id: string }> = p.relationships?.parents ?? [];
            for (const parent of parents) {
                if (!graph.hasNode(parent.id) || view?.people.has(parent.id)) continue;
                const key = `pc:${nodeId}:${parent.id}`;
                if (!edgeSet.has(key)) {
                    edgeSet.add(key);
                    edges.push({ source: nodeId, target: parent.id, type: 'parent_child' });
                }
            }

            // Spouse edges: the couples of `_computed`, each once (both partners list the other)
            for (const spouse of (attributes._computed?.allSpouses ?? []) as Spouse[]) {
                if (view?.people.has(spouse.id)) continue;
                const [a, b] = [nodeId, spouse.id].sort();
                const key = `sp:${a}:${b}`;
                if (!edgeSet.has(key)) {
                    edgeSet.add(key);
                    edges.push({ source: a, target: b, type: 'spouse', status: spouse.status });
                }
            }
        });

        return { nodes, edges };
    });

    server.post<{
        Body: { name?: string; description?: string }
    }>('/api/system/snapshot', async (request, reply) => {
        const { name, description } = request.body;

        if (!name) {
            return reply.status(400).send({
                error: 'Snapshot name is required',
                code: 'MISSING_NAME'
            });
        }
        // The name becomes refs/tags/<name>: it must be a valid tag name, never a path
        if (typeof name !== 'string' || !isValidTagName(name)) {
            return reply.status(400).send({
                error: 'Snapshot name must be a valid git tag name (no spaces, "..", or ~^:?*[\\)',
                code: 'INVALID_NAME'
            });
        }

        try {
            if (txManager.hasPending()) {
                await txManager.flush();
            }

            const gitDir = path.join(dataDir, '.git');
            try {
                await fs.access(gitDir);
            } catch {
                return reply.status(500).send({
                    error: 'Not a git repository',
                    code: 'NOT_GIT_REPO'
                });
            }

            try {
                await git.log({ fs: nodeFs, dir: dataDir, depth: 1 });
            } catch {
                try {
                    // Keep what .gitignore holds (such as the _meta/auth.yaml line); create it if missing
                    const gitignorePath = path.join(dataDir, '.gitignore');
                    await fs.writeFile(gitignorePath, '# LegacyGraph\n', { flag: 'wx' }).catch((err: NodeJS.ErrnoException) => {
                        if (err.code !== 'EEXIST') throw err;
                    });
                    await git.add({ fs: nodeFs, dir: dataDir, filepath: '.gitignore' });
                    await git.commit({
                        fs: nodeFs,
                        dir: dataDir,
                        message: 'Initial commit',
                        author: { name: 'LegacyGraph', email: 'legacygraph@localhost' }
                    });
                } catch {
                    // Ignore if already exists
                }
            }

            await git.annotatedTag({
                fs: nodeFs,
                dir: dataDir,
                ref: name,
                message: typeof description === 'string' && description.trim() ? description.trim() : `Snapshot: ${name}`,
                // The signed-in user (the server's identity when auth is off)
                tagger: await txManager.identityFor(requestUsername(request)),
            });

            return {
                tag: name,
                timestamp: new Date().toISOString()
            };
        } catch (error: unknown) {
            console.error('[API] Snapshot error:', error);
            return reply.status(500).send({
                error: 'Failed to create snapshot',
                code: 'SNAPSHOT_ERROR',
                details: error instanceof Error ? error.message : String(error)
            });
        }
    });
}
