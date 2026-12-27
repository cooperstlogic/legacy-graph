import { useState } from 'react';
import { ChevronDown, ChevronRight, History, Loader2, RotateCcw } from 'lucide-react';
import { usePermissions } from '@/shared/api/auth';
import { RestoreDialog } from '@/shared/components/RestoreDialog';
import { useGitCommitDetail, useGitLog } from '@/shared/api/hooks';
import type { GitCommitSummary, GitFileChange } from '@/shared/api/git';
import { relativeTime } from '@/shared/lib/gitFormat';
import { cn } from '@/shared/lib/cn';
import { Button } from '@/shared/ui/button';
import { Skeleton } from '@/shared/ui/skeleton';
import { SettingsSection } from './SettingsSection';

const PAGE_SIZE = 20;

/** Settings → History Log (SPECIFICATION.md §6.12 Section 3). */
export function HistoryLogPanel() {
    const [offset, setOffset] = useState(0);
    const { data, isLoading, isError, isPlaceholderData } = useGitLog({ limit: PAGE_SIZE, offset });
    const [open, setOpen] = useState<ReadonlySet<string>>(new Set());

    const toggle = (hash: string) => setOpen(prev => {
        const next = new Set(prev);
        if (next.has(hash)) next.delete(hash); else next.add(hash);
        return next;
    });

    const totalPages = data ? Math.max(1, Math.ceil(data.totalCount / PAGE_SIZE)) : 1;
    const page = Math.floor(offset / PAGE_SIZE) + 1;

    return (
        <SettingsSection id="history-log" title="History Log" icon={History}>
            {isLoading ? (
                <div className="space-y-2">
                    {Array.from({ length: 3 }).map((_, i) => <Skeleton key={i} className="h-10 w-full" />)}
                </div>
            ) : isError || !data ? (
                <p className="text-sm text-muted-foreground">History is unavailable.</p>
            ) : data.commits.length === 0 ? (
                <p className="text-sm text-muted-foreground">No commits yet.</p>
            ) : (
                <>
                    <ul className={cn('divide-y divide-border rounded-lg border border-border', isPlaceholderData && 'opacity-60')}>
                        {data.commits.map(commit => (
                            <CommitRow
                                key={commit.fullHash}
                                commit={commit}
                                open={open.has(commit.fullHash)}
                                onToggle={() => toggle(commit.fullHash)}
                            />
                        ))}
                    </ul>
                    {totalPages > 1 && (
                        <div className="flex items-center justify-between">
                            <Button
                                variant="outline"
                                size="sm"
                                disabled={offset === 0}
                                onClick={() => setOffset(o => Math.max(0, o - PAGE_SIZE))}
                            >
                                Newer
                            </Button>
                            <span className="text-xs text-muted-foreground">Page {page} of {totalPages}</span>
                            <Button
                                variant="outline"
                                size="sm"
                                disabled={page >= totalPages || isPlaceholderData}
                                onClick={() => setOffset(o => o + PAGE_SIZE)}
                            >
                                Older
                            </Button>
                        </div>
                    )}
                </>
            )}
        </SettingsSection>
    );
}

function CommitRow({ commit, open, onToggle }: { commit: GitCommitSummary; open: boolean; onToggle: () => void }) {
    const files = commit.filesChanged;
    return (
        <li>
            <button
                type="button"
                aria-expanded={open}
                onClick={onToggle}
                className="flex w-full items-center gap-3 px-3 py-2 text-left text-sm hover:bg-muted/50"
            >
                <span className="font-mono text-xs text-muted-foreground shrink-0">{commit.hash}</span>{' '}
                <span className={cn('min-w-0 flex-1', open ? 'break-words' : 'truncate')} title={commit.message}>{commit.message}</span>{' '}
                <span className="hidden md:block max-w-1/2 shrink-0 truncate text-xs text-muted-foreground">
                    {commit.author} · {relativeTime(commit.timestamp)}
                    {files !== null && ` · ${files} ${files === 1 ? 'file' : 'files'}`}
                </span>
                {open ? <ChevronDown className="h-4 w-4 shrink-0" /> : <ChevronRight className="h-4 w-4 shrink-0" />}
            </button>
            {open && <CommitFiles commit={commit} />}
        </li>
    );
}

const STATUS_MARK: Record<GitFileChange['status'], { mark: string; className: string; label: string }> = {
    added: { mark: '+', className: 'text-emerald-600 dark:text-emerald-400', label: 'Added' },
    modified: { mark: 'M', className: 'text-amber-600 dark:text-amber-400', label: 'Modified' },
    deleted: { mark: '-', className: 'text-red-600 dark:text-red-400', label: 'Deleted' },
};

function CommitFiles({ commit }: { commit: GitCommitSummary }) {
    const { data, isLoading, isError } = useGitCommitDetail(commit.fullHash, true);
    const { isAdmin } = usePermissions();
    const [restoring, setRestoring] = useState(false);
    const message = commit.message;

    return (
        <div className="px-3 pb-3 pl-6 text-xs">
            {isLoading ? (
                <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" aria-label="Loading changes" />
            ) : isError || !data ? (
                <p className="text-muted-foreground">Could not load this commit.</p>
            ) : (
                <>
                    <p className="mb-1 text-muted-foreground">
                        {data.author}{data.email && ` <${data.email}>`} · {new Date(data.timestamp).toLocaleString()}
                    </p>
                    {data.files.length === 0 ? (
                        <p className="text-muted-foreground">No file changes.</p>
                    ) : (
                        <ul aria-label={`Files changed in ${message}`} className="space-y-0.5 font-mono">
                            {data.files.map(file => {
                                const s = STATUS_MARK[file.status];
                                return (
                                    <li key={file.path} className="flex gap-2">
                                        <span className={cn('w-3 shrink-0 font-bold', s.className)} title={s.label}>
                                            {s.mark}
                                        </span>
                                        <span className="sr-only">{s.label}: </span>
                                        <span className="min-w-0 break-all">{file.path}</span>
                                    </li>
                                );
                            })}
                        </ul>
                    )}
                    {data.truncated && (
                        <p className="mt-1 text-muted-foreground">…and {data.totalFiles - data.files.length} more files</p>
                    )}
                    {isAdmin && (
                        <Button variant="outline" size="sm" className="mt-2 h-7 text-xs" onClick={() => setRestoring(true)}>
                            <RotateCcw className="h-3 w-3 mr-1" /> Restore to this commit
                        </Button>
                    )}
                    {restoring && (
                        <RestoreDialog
                            scope="full"
                            target={{ ref: commit.fullHash, label: commit.hash, timestamp: commit.timestamp }}
                            onClose={() => setRestoring(false)}
                        />
                    )}
                </>
            )}
        </div>
    );
}
