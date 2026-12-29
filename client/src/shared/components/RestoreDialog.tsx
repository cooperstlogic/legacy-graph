import { useNavigate } from '@tanstack/react-router';
import { toast } from 'sonner';
import { AlertTriangle, Loader2, ShieldCheck } from 'lucide-react';
import { useGitCommitDetail, useRestore } from '@/shared/api/hooks';
import { failureReason } from '@/shared/api/errors';
import { isForbidden } from '@/shared/lib/errorToast';
import { relativeTime } from '@/shared/lib/gitFormat';
import { comparePersonSummaries, findPersonFile, summarizePersonYaml, type PersonSummary } from '@/shared/lib/personSnapshot';
import { cn } from '@/shared/lib/cn';
import { Button } from '@/shared/ui/button';
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/shared/ui/dialog';
import { useState } from 'react';

export interface RestoreTarget {
    /** What to restore to: a commit hash or a snapshot (tag) name. */
    ref: string;
    /** How to show it: a short hash or the snapshot name. */
    label: string;
    timestamp: number;
}

type RestoreDialogProps = { target: RestoreTarget; onClose: () => void } & (
    | { scope: 'full' }
    | {
        scope: 'person';
        personId: string;
        /** The person now (null when they have been deleted since). */
        current: PersonSummary | null;
    }
);

/**
 * Confirm a restore (SPECIFICATION.md §6.12 RestoreDialog). Full: every file goes back to
 * `target`, HEAD is detached and the graph is rebuilt. Person: one person's file comes back
 * as a new commit, with a field-level preview of what changes.
 */
export function RestoreDialog(props: RestoreDialogProps) {
    const { target, onClose } = props;
    const restore = useRestore();
    const navigate = useNavigate();
    const [error, setError] = useState<string | null>(null);

    const handleRestore = () => {
        setError(null);
        const body = props.scope === 'full'
            ? { scope: 'full' as const, ref: target.ref }
            : { scope: 'person' as const, ref: target.ref, personId: props.personId };
        restore.mutate(body, {
            onSuccess: () => {
                onClose();
                if (props.scope === 'full') {
                    toast.success(`Restored everything to ${target.label}`, {
                        description: 'The graph is being rebuilt. Create a branch in Settings to keep working on this version.',
                    });
                    navigate({ to: '/' });
                } else {
                    toast.success(`Restored this person to ${target.label}`);
                }
            },
            onError: (err) => {
                // A 403 already shows the permission toast (AuthGate)
                if (!isForbidden(err)) setError(failureReason(err, 'Restore failed'));
            },
        });
    };

    const when = `${new Date(target.timestamp).toLocaleString()} (${relativeTime(target.timestamp)})`;

    return (
        <Dialog open onOpenChange={(open) => { if (!open && !restore.isPending) onClose(); }}>
            <DialogContent size="fit">
                <DialogHeader>
                    <DialogTitle className="flex items-center gap-2">
                        {props.scope === 'full'
                            ? <><AlertTriangle className="h-5 w-5 text-amber-500" /> Restore everything?</>
                            : <><ShieldCheck className="h-5 w-5 text-emerald-500" /> Restore this person?</>}
                    </DialogTitle>
                    <DialogDescription asChild>
                        {props.scope === 'full' ? (
                            <p>
                                This will restore <strong>all</strong> files to the state at{' '}
                                <span className="font-mono">{target.label}</span> from {when}. Uncommitted changes
                                are committed first, so they stay in history. The repository will enter detached HEAD
                                state, and the graph will be rebuilt automatically.
                            </p>
                        ) : (
                            <p>
                                This is <strong>safe</strong>: a new commit will be created with this person as they were
                                at <span className="font-mono">{target.label}</span> ({when}). Your commit history is fully
                                preserved. Marriages and divorces it adds, changes or removes change on the partners&rsquo; pages too, except that a partner keeps those already on their own page at that time.
                            </p>
                        )}
                    </DialogDescription>
                </DialogHeader>

                {(props.scope === 'person' || error) && (
                    <DialogBody className="space-y-4">
                        {props.scope === 'person' && (
                            <PersonPreview hash={target.ref} personId={props.personId} current={props.current} />
                        )}
                        {error && <p role="alert" className="text-sm text-destructive wrap-anywhere">{error}</p>}
                    </DialogBody>
                )}

                <DialogFooter>
                    <Button variant="outline" onClick={onClose} disabled={restore.isPending}>Cancel</Button>
                    <Button
                        variant={props.scope === 'full' ? 'destructive' : 'default'}
                        onClick={handleRestore}
                        disabled={restore.isPending}
                    >
                        {restore.isPending && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}
                        {props.scope === 'full' ? 'Restore to this commit' : 'Restore this person'}
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}

function PersonPreview({ hash, personId, current }: { hash: string; personId: string; current: PersonSummary | null }) {
    const { data, isLoading, isError } = useGitCommitDetail(hash, true);

    if (isLoading) {
        return <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" aria-label="Loading preview" />;
    }
    const file = data ? findPersonFile(data.files, personId) : undefined;
    const target = file?.after ? summarizePersonYaml(file.after) : null;
    if (isError || !target) {
        return <p className="text-xs text-muted-foreground">A preview of this version is not available.</p>;
    }

    return (
        <table aria-label="What changes" className="w-full text-xs">
            <thead>
                <tr className="text-left text-muted-foreground">
                    <th className="py-1 font-medium" />
                    <th className="py-1 font-medium">Now</th>
                    <th className="py-1 font-medium">After restore</th>
                </tr>
            </thead>
            <tbody>
                {comparePersonSummaries(current, target).map(row => (
                    <tr key={row.label} className={cn(row.changed && 'bg-amber-500/10')}>
                        <th scope="row" className="py-1 pr-2 text-left font-medium text-muted-foreground">{row.label}</th>
                        <td className="py-1 pr-2 wrap-anywhere">{row.current}</td>
                        <td className={cn('py-1 wrap-anywhere', row.changed && 'font-medium')}>{row.target}</td>
                    </tr>
                ))}
            </tbody>
        </table>
    );
}
