// Git history & recovery API (SPECIFICATION.md §7.2).
import { apiFetch } from './client';
import { throwApiError } from './errors';

export interface GitLastCommit {
    hash: string;
    fullHash: string;
    message: string;
    author: string;
    timestamp: number;
}

export interface GitStatus {
    /** Null when HEAD is detached (or there is no repository). */
    branch: string | null;
    dirty: boolean;
    /** Labels of writes not yet committed, e.g. "Johann Bach". */
    pendingFiles: string[];
    hasPending: boolean;
    lastCommit: GitLastCommit | null;
}

export interface GitCommitSummary {
    hash: string;
    fullHash: string;
    message: string;
    author: string;
    email: string;
    timestamp: number;
    filesChanged: number | null;
}

export interface GitLogPage {
    commits: GitCommitSummary[];
    totalCount: number;
    offset: number;
    limit: number;
}

export interface GitFileChange {
    path: string;
    status: 'added' | 'modified' | 'deleted';
    isBinary: boolean;
    before: string | null;
    after: string | null;
}

export interface GitCommitDetail extends Omit<GitCommitSummary, 'filesChanged'> {
    fullMessage: string;
    parents: string[];
    files: GitFileChange[];
    truncated: boolean;
    totalFiles: number;
}

export interface GitSnapshot {
    name: string;
    message: string | null;
    taggerName: string | null;
    timestamp: number;
    targetCommit: { hash: string; fullHash: string; message: string; timestamp: number };
}

export interface CommitResult {
    committed: boolean;
    hash: string | null;
    timestamp: number | null;
}

export type RestoreRequest =
    | { scope: 'full'; ref: string }
    | { scope: 'person'; ref: string; personId: string };

export type RestoreResult =
    | { scope: 'full'; ref: string; rebuildTriggered: true }
    | { scope: 'person'; personId: string; ref: string; hash: string | null; rebuildTriggered: false; _version: string };

const json = (body: unknown): RequestInit => ({
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
});

export const gitApi = {
    status: () => apiFetch<GitStatus>('/system/git-status'),
    log: (limit: number, offset: number) => apiFetch<GitLogPage>(`/system/git-log?limit=${limit}&offset=${offset}`),
    commit: (hash: string) => apiFetch<GitCommitDetail>(`/system/git-log/${encodeURIComponent(hash)}`),
    commitNow: (message?: string) => apiFetch<CommitResult>('/system/commit', json(message ? { message } : {})),
    snapshots: () => apiFetch<{ snapshots: GitSnapshot[] }>('/system/snapshots'),
    createSnapshot: (name: string, description?: string) =>
        apiFetch<{ tag: string; timestamp: string }>('/system/snapshot', json(description ? { name, description } : { name })),
    restore: (body: RestoreRequest) => apiFetch<RestoreResult>('/system/restore', json({ ...body, confirm: true })),
    createBranch: (name: string) => apiFetch<{ branch: string; hash: string | null }>('/system/branch', json({ name })),
    personHistory: (personId: string, limit: number, offset: number) =>
        apiFetch<GitLogPage>(`/people/${encodeURIComponent(personId)}/history?limit=${limit}&offset=${offset}`),
    deleteSnapshot: async (name: string): Promise<void> => {
        const response = await fetch(`/api/system/snapshots/${encodeURIComponent(name)}`, { method: 'DELETE' });
        if (!response.ok) await throwApiError(response);
    },
};
