import { useState } from 'react';
import { History, RotateCcw } from 'lucide-react';
import { usePersonHistory } from '@/shared/api/hooks';
import { usePermissions } from '@/shared/api/auth';
import type { GitCommitSummary } from '@/shared/api/git';
import type { PersonDetail } from '@/shared/api/people';
import { relativeTime } from '@/shared/lib/gitFormat';
import { summarizePerson } from '@/shared/lib/personSnapshot';
import { cn } from '@/shared/lib/cn';
import { Button } from '@/shared/ui/button';
import { Skeleton } from '@/shared/ui/skeleton';
import { RestoreDialog } from '@/shared/components/RestoreDialog';

const PAGE_SIZE = 10;

/** Person Detail → History tab (SPECIFICATION.md §6.12): commits that changed this person. */
export function PersonHistoryTab({ person }: { person: PersonDetail }) {
    const [offset, setOffset] = useState(0);
    const { data, isLoading, isError, isPlaceholderData } = usePersonHistory(person.id, { limit: PAGE_SIZE, offset });
    const { isAdmin } = usePermissions();
    const [restoring, setRestoring] = useState<GitCommitSummary | null>(null);

    if (isLoading) {
        return <div className="space-y-2">{Array.from({ length: 3 }).map((_, i) => <Skeleton key={i} className="h-12 w-full" />)}</div>;
    }
    if (isError || !data) {
        return <p className="p-4 text-center text-sm text-muted-foreground">History is unavailable.</p>;
    }
    if (data.commits.length === 0) {
        return (
            <div className="flex flex-col items-center gap-2 p-8 text-center text-sm text-muted-foreground">
                <History className="h-6 w-6" />
                No saved history yet. Changes appear here once they are committed.
            </div>
        );
    }

    const hasNewer = offset > 0;
    const hasOlder = offset + PAGE_SIZE < data.totalCount;

    return (
        <div className="space-y-3">
            <ol aria-label="Person history" className={cn('space-y-2', isPlaceholderData && 'opacity-60')}>
                {data.commits.map((commit, i) => (
                    <li key={commit.fullHash} className="rounded-lg border border-border p-2.5 text-xs">
                        <div className="flex items-baseline gap-2">
                            <span className="font-mono text-muted-foreground shrink-0">{commit.hash}</span>
                            <span className="min-w-0 break-words font-medium">{commit.message}</span>
                        </div>
                        <div className="mt-1 flex items-center justify-between gap-2">
                            <span className="text-muted-foreground">
                                {commit.author} · <time dateTime={new Date(commit.timestamp).toISOString()} title={new Date(commit.timestamp).toLocaleString()}>{relativeTime(commit.timestamp)}</time>
                                {offset === 0 && i === 0 && ' · latest'}
                            </span>
                            {isAdmin && (
                                <Button
                                    variant="ghost"
                                    size="sm"
                                    className="h-6 px-2 text-xs"
                                    aria-label={`Restore this version (${commit.hash})`}
                                    // The list is the previous page's until the new one loads
                                    disabled={isPlaceholderData}
                                    onClick={() => setRestoring(commit)}
                                >
                                    <RotateCcw className="h-3 w-3 mr-1" /> Restore this version
                                </Button>
                            )}
                        </div>
                    </li>
                ))}
            </ol>

            {(hasNewer || hasOlder) && (
                <div className="flex justify-between">
                    <Button variant="outline" size="sm" disabled={!hasNewer} onClick={() => setOffset(o => Math.max(0, o - PAGE_SIZE))}>
                        Newer
                    </Button>
                    <Button variant="outline" size="sm" disabled={!hasOlder || isPlaceholderData} onClick={() => setOffset(o => o + PAGE_SIZE)}>
                        Older
                    </Button>
                </div>
            )}

            {restoring && (
                <RestoreDialog
                    scope="person"
                    personId={person.id}
                    current={summarizePerson(person)}
                    target={{ ref: restoring.fullHash, label: restoring.hash, timestamp: restoring.timestamp }}
                    onClose={() => setRestoring(null)}
                />
            )}
        </div>
    );
}
