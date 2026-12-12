import { useState } from 'react';
import { toast } from 'sonner';
import { AlertTriangle, ChevronDown, ChevronRight, GitBranch, GitCommitHorizontal, Loader2 } from 'lucide-react';
import { useCommitNow, useGitStatus } from '@/shared/api/hooks';
import { usePermissions } from '@/shared/api/auth';
import { toastFailure } from '@/shared/lib/errorToast';
import { branchLabel, relativeTime } from '@/shared/lib/gitFormat';
import { Badge } from '@/shared/ui/badge';
import { Button } from '@/shared/ui/button';
import { Input } from '@/shared/ui/input';
import { Skeleton } from '@/shared/ui/skeleton';
import { SettingsSection } from './SettingsSection';

const MAX_COMMIT_MESSAGE = 1000;
const AMBER = 'bg-amber-500/10 text-amber-600 dark:text-amber-400 border-amber-500/20';
const GREEN = 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border-emerald-500/20';

/** Settings → Git Status (SPECIFICATION.md §6.12 Section 2). */
export function GitStatusPanel() {
    const { data: status, isLoading, isError } = useGitStatus();
    const { canEdit } = usePermissions();
    const commitNow = useCommitNow();
    const [message, setMessage] = useState('');
    const [showPending, setShowPending] = useState(true);

    const handleCommit = () => {
        commitNow.mutate(message.trim() || undefined, {
            onSuccess: (result) => {
                if (result.committed) {
                    toast.success('Changes committed');
                    setMessage('');
                } else {
                    toast('Nothing to commit');
                }
            },
            onError: (err) => toastFailure('Commit failed', err),
        });
    };

    return (
        <SettingsSection id="git-status" title="Git Status" icon={GitBranch}>
            {isLoading ? (
                <Skeleton className="h-16 w-full" />
            ) : isError || !status ? (
                <p className="text-sm text-muted-foreground">Git status is unavailable.</p>
            ) : !status.lastCommit && status.branch === null ? (
                <p className="text-sm text-muted-foreground">The data folder is not a git repository yet.</p>
            ) : (
                <div className="space-y-3">
                    <div className="flex flex-wrap items-center gap-2">
                        <Badge variant="outline" className="gap-1 font-mono" title={status.branch ?? 'Detached HEAD'}>
                            <GitBranch className="h-3 w-3" /> {branchLabel(status.branch)}
                        </Badge>
                        {status.hasPending ? (
                            <Badge variant="outline" className={AMBER}>{status.pendingFiles.length} pending</Badge>
                        ) : status.dirty ? (
                            <Badge variant="outline" className={AMBER}>Dirty</Badge>
                        ) : (
                            <Badge variant="outline" className={GREEN}>Clean</Badge>
                        )}
                    </div>

                    {status.branch === null && (
                        <p className="flex items-start gap-2 text-xs text-amber-600 dark:text-amber-400">
                            <AlertTriangle className="h-4 w-4 shrink-0" />
                            Detached HEAD: new changes are committed, but not on a branch.
                        </p>
                    )}

                    {status.lastCommit && (
                        <p className="text-xs text-muted-foreground">
                            {status.lastCommit.message} — {relativeTime(status.lastCommit.timestamp)}{' '}
                            <span className="font-mono">[{status.lastCommit.hash}]</span>
                        </p>
                    )}

                    {status.hasPending && (
                        <div>
                            <button
                                type="button"
                                className="flex items-center gap-1 text-xs font-medium text-muted-foreground hover:text-foreground"
                                aria-expanded={showPending}
                                onClick={() => setShowPending(v => !v)}
                            >
                                {showPending ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
                                Waiting to be committed
                            </button>
                            {showPending && (
                                <ul aria-label="Pending changes" className="mt-1 ml-4 list-disc space-y-0.5 text-xs">
                                    {status.pendingFiles.map(label => <li key={label}>{label}</li>)}
                                </ul>
                            )}
                        </div>
                    )}

                    {canEdit && (
                        <div className="flex gap-2">
                            <Input
                                aria-label="Commit message"
                                placeholder="Commit message (optional)"
                                value={message}
                                maxLength={MAX_COMMIT_MESSAGE}
                                onChange={(e) => setMessage(e.target.value)}
                                onKeyDown={(e) => { if (e.key === 'Enter' && status.hasPending && !commitNow.isPending) handleCommit(); }}
                                disabled={!status.hasPending}
                            />
                            <Button onClick={handleCommit} disabled={!status.hasPending || commitNow.isPending}>
                                {commitNow.isPending
                                    ? <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                                    : <GitCommitHorizontal className="h-4 w-4 mr-2" />}
                                Commit Now
                            </Button>
                        </div>
                    )}
                </div>
            )}
        </SettingsSection>
    );
}
