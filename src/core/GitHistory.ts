// src/core/GitHistory.ts — read-only views of the data repository's git history
// (SPECIFICATION.md §7.2 Git History & Recovery). All operations use isomorphic-git in-process.
import git, { type ReadCommitResult, type WalkerEntry } from 'isomorphic-git';
import * as nodeFs from 'fs';
import * as fs from 'fs/promises';
import * as path from 'path';

/** A commit as the history views list it. */
export interface CommitSummary {
    hash: string;
    fullHash: string;
    /** First line of the message. */
    message: string;
    /** Author name (the username for commits made by a signed-in user). */
    author: string;
    email: string;
    /** Author time, in milliseconds. */
    timestamp: number;
    /** Files the commit changed relative to its first parent, or null if that could not be read. */
    filesChanged: number | null;
}

export interface CommitPage {
    commits: CommitSummary[];
    totalCount: number;
    offset: number;
    limit: number;
}

export interface FileChange {
    path: string;
    status: 'added' | 'modified' | 'deleted';
    isBinary: boolean;
    before: string | null;
    after: string | null;
}

export interface CommitDetail extends Omit<CommitSummary, 'filesChanged'> {
    /** The full message. */
    fullMessage: string;
    parents: string[];
    files: FileChange[];
    /** True when the commit changed more than `MAX_DETAIL_FILES` files (only the first are listed). */
    truncated: boolean;
    totalFiles: number;
}

export interface Snapshot {
    name: string;
    /** The tag message (annotated tags), else null. */
    message: string | null;
    taggerName: string | null;
    /** Tag time (annotated tags) else the target commit's time, in milliseconds. */
    timestamp: number;
    targetCommit: { hash: string; fullHash: string; message: string; timestamp: number };
}

export const MAX_DETAIL_FILES = 50;
/** `GET /api/people/:id/history` walks at most this many commits back from HEAD. */
export const MAX_FILE_HISTORY_COMMITS = 1000;

const SHORT = 7;
const HEX = /^[0-9a-f]{4,40}$/i;

/**
 * `?limit&offset` for the history endpoints: limit defaults to 20 and is capped at 100,
 * offset defaults to 0. Null when either is not a non-negative integer (or limit is 0).
 */
export function parsePage(query: { limit?: string; offset?: string }): { limit: number; offset: number } | null {
    const parse = (raw: string | undefined, fallback: number) =>
        raw === undefined || raw === '' ? fallback : /^\d+$/.test(raw) ? Number(raw) : NaN;
    const limit = parse(query.limit, 20);
    const offset = parse(query.offset, 0);
    if (!Number.isSafeInteger(limit) || !Number.isSafeInteger(offset) || limit < 1) return null;
    return { limit: Math.min(limit, 100), offset };
}

const firstLine = (message: string) => message.split('\n')[0].trim();

/** Whether `dir` holds a git repository. */
export async function isGitRepo(dir: string): Promise<boolean> {
    try {
        await fs.access(path.join(dir, '.git'));
        return true;
    } catch {
        return false;
    }
}

/** HEAD's commit oid, or null (no repository, or no commits yet). */
export async function headOid(dir: string): Promise<string | null> {
    try {
        return await git.resolveRef({ fs: nodeFs, dir, ref: 'HEAD' });
    } catch {
        return null;
    }
}

/**
 * isomorphic-git's object cache (parsed packfile indexes and packs). Without one, every
 * object read from a packed repository re-reads and re-parses the pack index. Kept per
 * repository and replaced when HEAD moves, which bounds what it holds.
 */
type ObjectCache = object;

interface RepoCache {
    head: string;
    objects: ObjectCache;
    /** The full log from `head`, once read. */
    commits?: ReadCommitResult[];
    /** `fileHistory`'s matching commits per path, at `head`. */
    fileCommits: Map<string, ReadCommitResult[]>;
}

// History is append-only while HEAD stays put, so what is read at one HEAD stays valid.
const repoCaches = new Map<string, RepoCache>();

/** The cache for `dir` at its current HEAD (null without a repository or commits). */
async function repoCache(dir: string): Promise<RepoCache | null> {
    const head = await headOid(dir);
    if (!head) return null;
    let cached = repoCaches.get(dir);
    if (!cached || cached.head !== head) {
        cached = { head, objects: {}, fileCommits: new Map() };
        repoCaches.set(dir, cached);
    }
    return cached;
}

/** An object cache for one read: the repository's, else a fresh one. */
async function objectCache(dir: string): Promise<ObjectCache> {
    return (await repoCache(dir))?.objects ?? {};
}

/** Every commit reachable from HEAD, newest first ([] without a repository or commits). */
export async function fullLog(dir: string): Promise<ReadCommitResult[]> {
    const cached = await repoCache(dir);
    if (!cached) return [];
    cached.commits ??= await git.log({ fs: nodeFs, dir, ref: cached.head, cache: cached.objects });
    return cached.commits;
}

/**
 * The commit a ref names: a commit hash (4–40 hex characters, unique), or for `allowNames`
 * also `HEAD`, a tag or a branch. Tags are peeled to their commit. Null when nothing matches.
 * Names are matched against the repository's own tags and branches, never used as paths.
 */
export async function resolveCommit(dir: string, ref: string, allowNames = false): Promise<string | null> {
    if (!(await isGitRepo(dir))) return null;
    const cache = await objectCache(dir);
    try {
        let named: string | null = null;
        if (allowNames && ref === 'HEAD') {
            named = await headOid(dir);
        } else if (allowNames && (await git.listTags({ fs: nodeFs, dir })).includes(ref)) {
            named = await git.resolveRef({ fs: nodeFs, dir, ref: `refs/tags/${ref}` });
        } else if (allowNames && (await git.listBranches({ fs: nodeFs, dir })).includes(ref)) {
            named = await git.resolveRef({ fs: nodeFs, dir, ref: `refs/heads/${ref}` });
        }
        // A name is peeled to its commit; a hash must name a commit itself (a tag object's
        // hash is not a commit hash)
        if (named) return await peelToCommit(dir, named, cache);
        if (!HEX.test(ref)) return null;
        const oid = await git.expandOid({ fs: nodeFs, dir, oid: ref.toLowerCase(), cache });
        const object = await git.readObject({ fs: nodeFs, dir, oid, format: 'content', cache });
        return object.type === 'commit' ? oid : null;
    } catch {
        return null;
    }
}

/** Follow tag objects to the commit they point at; null if the object is not a commit. */
async function peelToCommit(dir: string, oid: string, cache: ObjectCache): Promise<string | null> {
    let current = oid;
    for (let depth = 0; depth < 10; depth++) {
        const object = await git.readObject({ fs: nodeFs, dir, oid: current, format: 'content', cache });
        if (object.type === 'commit') return current;
        if (object.type !== 'tag') return null;
        const { tag } = await git.readTag({ fs: nodeFs, dir, oid: current, cache });
        current = tag.object;
    }
    return null;
}

/**
 * Whether `name` is a valid tag name (git check-ref-format, applied to `refs/tags/<name>`):
 * it cannot leave `refs/tags`, hold `..`, control characters, space, `~^:?*[\`, `@{`,
 * empty or dot-led components, or end in `/`, `.` or `.lock`.
 */
export function isValidTagName(name: string): boolean {
    if (!name || name === '@' || name.startsWith('/') || name.endsWith('/') || name.endsWith('.')) return false;
    // eslint-disable-next-line no-control-regex -- control characters are what is refused
    if (/[\x00-\x20\x7f~^:?*[\\]/.test(name) || name.includes('..') || name.includes('@{')) return false;
    return name.split('/').every(part => part !== '' && !part.startsWith('.') && !part.endsWith('.lock'));
}

/** Whether `name` is a valid branch name: a valid ref name under `refs/heads`, not `HEAD`, not starting with `-`. */
export function isValidBranchName(name: string): boolean {
    return isValidTagName(name) && name !== 'HEAD' && !name.startsWith('-');
}

/**
 * Whether a new branch `name` clashes with an existing one: the same name ignoring case
 * (case-insensitive disks cannot hold both refs), or one being a folder of the other
 * (`main` and `main/x` cannot both exist, as a ref is a file).
 */
export function branchNameClashes(existing: string[], name: string): boolean {
    const wanted = name.toLowerCase();
    return existing.some(branch => {
        const have = branch.toLowerCase();
        return have === wanted || have.startsWith(`${wanted}/`) || wanted.startsWith(`${have}/`);
    });
}

/** The blob oid of `filePath` at a commit, or null if the file does not exist there. */
export async function resolveBlobAtCommit(
    dir: string, commitOid: string, filePath: string, cache?: ObjectCache,
): Promise<string | null> {
    const segments = filePath.split(/[\\/]/).filter(Boolean);
    if (segments.length === 0) return null;
    const objects = cache ?? await objectCache(dir);
    try {
        const { commit } = await git.readCommit({ fs: nodeFs, dir, oid: commitOid, cache: objects });
        let treeOid = commit.tree;
        for (let i = 0; i < segments.length; i++) {
            const { tree } = await git.readTree({ fs: nodeFs, dir, oid: treeOid, cache: objects });
            const entry = tree.find(e => e.path === segments[i]);
            if (!entry) return null;
            if (i === segments.length - 1) return entry.type === 'blob' ? entry.oid : null;
            if (entry.type !== 'tree') return null;
            treeOid = entry.oid;
        }
    } catch {
        return null;
    }
    return null;
}

interface RawChange { path: string; status: FileChange['status']; before: string | null; after: string | null }

/** Files that differ between a commit and its first parent (all files for a root commit). */
async function changedFiles(dir: string, commit: ReadCommitResult, cache: ObjectCache): Promise<RawChange[]> {
    const parent = commit.commit.parent[0];
    const trees = parent
        ? [git.TREE({ ref: parent }), git.TREE({ ref: commit.oid })]
        : [git.TREE({ ref: commit.oid })];
    const changes = await git.walk({
        fs: nodeFs, dir, trees, cache,
        map: async (filepath: string, entries: Array<WalkerEntry | null>) => {
            if (filepath === '.') return undefined;
            const [a, b] = parent ? entries : [null, entries[0]];
            const [aType, bType] = [a ? await a.type() : null, b ? await b.type() : null];
            const [aOid, bOid] = [a ? await a.oid() : null, b ? await b.oid() : null];
            // Identical subtrees: nothing below them changed
            if (aType === 'tree' && bType === 'tree') return aOid === bOid ? null : undefined;
            const before = aType === 'blob' ? aOid : null;
            const after = bType === 'blob' ? bOid : null;
            if (before === after) return undefined;
            const status: FileChange['status'] = before && after ? 'modified' : after ? 'added' : 'deleted';
            return { path: filepath, status, before, after } satisfies RawChange;
        },
    }) as RawChange[] | undefined;
    return (changes ?? []).sort((x, y) => x.path.localeCompare(y.path));
}

function summarize(commit: ReadCommitResult, filesChanged: number | null): CommitSummary {
    return {
        hash: commit.oid.slice(0, SHORT),
        fullHash: commit.oid,
        message: firstLine(commit.commit.message),
        author: commit.commit.author.name,
        email: commit.commit.author.email,
        timestamp: commit.commit.author.timestamp * 1000,
        filesChanged,
    };
}

async function summarizeAll(dir: string, commits: ReadCommitResult[]): Promise<CommitSummary[]> {
    const cache = await objectCache(dir);
    return Promise.all(commits.map(async commit => {
        let count: number | null;
        try {
            count = (await changedFiles(dir, commit, cache)).length;
        } catch {
            count = null;
        }
        return summarize(commit, count);
    }));
}

/** A page of the history reachable from HEAD, newest first. */
export async function listCommits(dir: string, limit: number, offset: number): Promise<CommitPage> {
    const commits = await fullLog(dir);
    return {
        commits: await summarizeAll(dir, commits.slice(offset, offset + limit)),
        totalCount: commits.length,
        offset,
        limit,
    };
}

/**
 * A page of the commits (from the latest `MAX_FILE_HISTORY_COMMITS`) that changed one
 * file: its blob differs from the first parent's.
 */
export async function fileHistory(dir: string, filePath: string, limit: number, offset: number): Promise<CommitPage> {
    const commits = (await fullLog(dir)).slice(0, MAX_FILE_HISTORY_COMMITS);
    const cached = await repoCache(dir);
    let touching = cached?.fileCommits.get(filePath);
    if (!touching) {
        const cache = cached?.objects ?? {};
        const blobAt = new Map<string, Promise<string | null>>();
        const blob = (oid: string) => {
            if (!blobAt.has(oid)) blobAt.set(oid, resolveBlobAtCommit(dir, oid, filePath, cache));
            return blobAt.get(oid)!;
        };
        touching = [];
        for (const commit of commits) {
            const parent = commit.commit.parent[0];
            const [now, before] = await Promise.all([blob(commit.oid), parent ? blob(parent) : Promise.resolve(null)]);
            if (now !== before) touching.push(commit);
        }
        cached?.fileCommits.set(filePath, touching);
    }
    return {
        commits: await summarizeAll(dir, touching.slice(offset, offset + limit)),
        totalCount: touching.length,
        offset,
        limit,
    };
}

/** Whether content looks binary: a NUL byte in its first 8000 bytes (git's heuristic). */
function isBinary(content: Uint8Array): boolean {
    return content.subarray(0, 8000).includes(0);
}

/** A commit and its files' content before and after (null for an unknown or malformed hash). */
export async function commitDetail(dir: string, hash: string): Promise<CommitDetail | null> {
    const oid = await resolveCommit(dir, hash);
    if (!oid) return null;
    const cache = await objectCache(dir);
    const [commit] = await git.log({ fs: nodeFs, dir, ref: oid, depth: 1, cache });
    const changes = await changedFiles(dir, commit, cache);
    const readText = async (blobOid: string | null): Promise<{ text: string | null; binary: boolean }> => {
        if (!blobOid) return { text: null, binary: false };
        const { blob } = await git.readBlob({ fs: nodeFs, dir, oid: blobOid, cache });
        return isBinary(blob) ? { text: null, binary: true } : { text: Buffer.from(blob).toString('utf8'), binary: false };
    };
    const files: FileChange[] = [];
    for (const change of changes.slice(0, MAX_DETAIL_FILES)) {
        const [before, after] = await Promise.all([readText(change.before), readText(change.after)]);
        const binary = before.binary || after.binary;
        files.push({
            path: change.path,
            status: change.status,
            isBinary: binary,
            before: binary ? null : before.text,
            after: binary ? null : after.text,
        });
    }
    const { filesChanged: _ignored, ...summary } = summarize(commit, changes.length);
    return {
        ...summary,
        fullMessage: commit.commit.message,
        parents: commit.commit.parent,
        files,
        truncated: changes.length > MAX_DETAIL_FILES,
        totalFiles: changes.length,
    };
}

/** Every tag, newest first. */
export async function listSnapshots(dir: string): Promise<Snapshot[]> {
    if (!(await isGitRepo(dir))) return [];
    const names = await git.listTags({ fs: nodeFs, dir });
    const cache = await objectCache(dir);
    const snapshots: Snapshot[] = [];
    for (const name of names) {
        try {
            const oid = await git.resolveRef({ fs: nodeFs, dir, ref: `refs/tags/${name}` });
            const object = await git.readObject({ fs: nodeFs, dir, oid, format: 'content', cache });
            let message: string | null = null;
            let taggerName: string | null = null;
            let tagTime: number | null = null;
            if (object.type === 'tag') {
                const { tag } = await git.readTag({ fs: nodeFs, dir, oid, cache });
                message = tag.message.trim() || null;
                taggerName = tag.tagger?.name ?? null;
                tagTime = tag.tagger ? tag.tagger.timestamp * 1000 : null;
            }
            const commitOid = await peelToCommit(dir, oid, cache);
            if (!commitOid) continue; // a tag of a tree or blob is not a snapshot
            const { commit } = await git.readCommit({ fs: nodeFs, dir, oid: commitOid, cache });
            const commitTime = commit.author.timestamp * 1000;
            snapshots.push({
                name,
                message,
                taggerName,
                timestamp: tagTime ?? commitTime,
                targetCommit: {
                    hash: commitOid.slice(0, SHORT),
                    fullHash: commitOid,
                    message: firstLine(commit.message),
                    timestamp: commitTime,
                },
            });
        } catch {
            // An unreadable tag is skipped rather than failing the list
        }
    }
    return snapshots.sort((a, b) => b.timestamp - a.timestamp || a.name.localeCompare(b.name));
}

/** Delete a tag. False when there is no tag of that name. */
export async function deleteSnapshot(dir: string, name: string): Promise<boolean> {
    if (!(await isGitRepo(dir))) return false;
    // Only names the repository lists: never a path built from user input
    if (!(await git.listTags({ fs: nodeFs, dir })).includes(name)) return false;
    await git.deleteTag({ fs: nodeFs, dir, ref: name });
    return true;
}

export interface GitStatus {
    branch: string | null;
    dirty: boolean;
    lastCommit: Omit<CommitSummary, 'filesChanged' | 'email'> | null;
}

/** Server-owned cache files (`_meta/.<name>`), which the dirty check ignores. */
export function isServerCacheFile(filepath: string): boolean {
    return filepath.startsWith('_meta/.') && !filepath.slice('_meta/'.length).includes('/');
}

/** Folder metadata that macOS Finder writes into any directory it shows. */
function isFinderFile(filepath: string): boolean {
    return filepath === '.DS_Store' || filepath.endsWith('/.DS_Store');
}

/** Branch (null when detached or no repository), working-tree state and the last commit. */
export async function gitStatus(dir: string): Promise<GitStatus> {
    if (!(await isGitRepo(dir))) return { branch: null, dirty: false, lastCommit: null };
    const branch = (await git.currentBranch({ fs: nodeFs, dir, fullname: false })) ?? null;
    // The server's own caches in _meta/ (dot files: graph cache, search index, geocode
    // caches) are not data: skipping them keeps a plain `git init` repo from reading as
    // dirty forever, and spares hashing multi-MB files on every poll. Finder's .DS_Store
    // files are not data either.
    const matrix = await git.statusMatrix({
        fs: nodeFs, dir, cache: await objectCache(dir), filter: filepath => !isServerCacheFile(filepath) && !isFinderFile(filepath),
    });
    const dirty = matrix.some(([, head, workdir, stage]) => !(head === 1 && workdir === 1 && stage === 1));
    const [latest] = await fullLog(dir);
    let lastCommit: GitStatus['lastCommit'] = null;
    if (latest) {
        const { filesChanged: _f, email: _e, ...rest } = summarize(latest, null);
        lastCommit = rest;
    }
    return { branch, dirty, lastCommit };
}
