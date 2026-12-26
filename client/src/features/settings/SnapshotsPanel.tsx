import { useState } from 'react';
import { toast } from 'sonner';
import { Camera, Loader2, Plus, RotateCcw, Trash2 } from 'lucide-react';
import { RestoreDialog } from '@/shared/components/RestoreDialog';
import { useCreateSnapshot, useDeleteSnapshot, useSnapshots } from '@/shared/api/hooks';
import { usePermissions } from '@/shared/api/auth';
import type { GitSnapshot } from '@/shared/api/git';
import { failureReason } from '@/shared/api/errors';
import { isForbidden, toastFailure } from '@/shared/lib/errorToast';
import { Badge } from '@/shared/ui/badge';
import { Button } from '@/shared/ui/button';
import { Input } from '@/shared/ui/input';
import { Label } from '@/shared/ui/label';
import { Skeleton } from '@/shared/ui/skeleton';
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/shared/ui/dialog';
import { SettingsSection } from './SettingsSection';

/** Settings → Snapshots (SPECIFICATION.md §6.12 Section 4). */
export function SnapshotsPanel() {
    const { data: snapshots, isLoading, isError } = useSnapshots();
    const { canEdit, isAdmin } = usePermissions();
    const [dialogOpen, setDialogOpen] = useState(false);

    return (
        <SettingsSection
            id="snapshots"
            title="Snapshots"
            icon={Camera}
            action={canEdit && (
                <Button variant="outline" size="sm" onClick={() => setDialogOpen(true)}>
                    <Plus className="h-4 w-4 mr-1" /> New Snapshot
                </Button>
            )}
        >
            {isLoading ? (
                <Skeleton className="h-20 w-full" />
            ) : isError || !snapshots ? (
                <p className="text-sm text-muted-foreground">Snapshots are unavailable.</p>
            ) : snapshots.length === 0 ? (
                <p className="text-sm text-muted-foreground">No snapshots yet. A snapshot marks the current state so you can find it again.</p>
            ) : (
                <div className="grid gap-3 md:grid-cols-2">
                    {snapshots.map(snapshot => (
                        <SnapshotCard key={snapshot.name} snapshot={snapshot} isAdmin={isAdmin} />
                    ))}
                </div>
            )}
            {/* Mounted only while open, so each opening starts empty */}
            {dialogOpen && <NewSnapshotDialog onClose={() => setDialogOpen(false)} />}
        </SettingsSection>
    );
}

function SnapshotCard({ snapshot, isAdmin }: { snapshot: GitSnapshot; isAdmin: boolean }) {
    const deleteSnapshot = useDeleteSnapshot();
    const [restoring, setRestoring] = useState(false);
    const titleId = `snapshot-${snapshot.name}`;
    // The default message says nothing the name doesn't
    const description = snapshot.message && snapshot.message !== `Snapshot: ${snapshot.name}` ? snapshot.message : null;

    const confirmDelete = () => {
        toast(`Delete snapshot "${snapshot.name}"?`, {
            description: 'Only the snapshot marker is removed; no data or history is lost.',
            action: {
                label: 'Delete',
                onClick: () => deleteSnapshot.mutate(snapshot.name, {
                    onSuccess: () => toast.success(`Snapshot "${snapshot.name}" deleted`),
                    onError: (err) => toastFailure('Could not delete the snapshot', err),
                }),
            },
        });
    };

    return (
        <article aria-labelledby={titleId} className="min-w-0 space-y-1.5 rounded-lg border border-border bg-card p-3">
            <div className="flex items-start justify-between gap-2">
                <h3 id={titleId} className="min-w-0 truncate text-sm font-semibold" title={snapshot.name}>{snapshot.name}</h3>
                {isAdmin && (
                    <Button
                        variant="ghost"
                        size="icon"
                        className="h-7 w-7 shrink-0 text-muted-foreground hover:text-destructive"
                        aria-label={`Delete snapshot ${snapshot.name}`}
                        disabled={deleteSnapshot.isPending}
                        onClick={confirmDelete}
                    >
                        <Trash2 className="h-4 w-4" />
                    </Button>
                )}
            </div>
            <p className="text-xs text-muted-foreground">
                {new Date(snapshot.timestamp).toLocaleString()}
                {snapshot.taggerName && ` · ${snapshot.taggerName}`}
            </p>
            {description && <p className="text-xs">{description}</p>}
            <div className="flex min-w-0 items-center gap-2">
                <Badge variant="outline" className="shrink-0 font-mono">{snapshot.targetCommit.hash}</Badge>
                <span className="truncate text-xs text-muted-foreground" title={snapshot.targetCommit.message}>
                    {snapshot.targetCommit.message}
                </span>
            </div>
            {isAdmin && (
                <Button
                    variant="outline"
                    size="sm"
                    className="h-7 text-xs"
                    aria-label={`Restore snapshot ${snapshot.name}`}
                    onClick={() => setRestoring(true)}
                >
                    <RotateCcw className="h-3 w-3 mr-1" /> Restore
                </Button>
            )}
            {restoring && (
                <RestoreDialog
                    scope="full"
                    target={{ ref: snapshot.name, label: snapshot.name, timestamp: snapshot.targetCommit.timestamp }}
                    onClose={() => setRestoring(false)}
                />
            )}
        </article>
    );
}

/** The New Snapshot dialog (also opened by the Command Palette's Create Snapshot). Mount it to open it. */
export function NewSnapshotDialog({ onClose }: { onClose: () => void }) {
    const createSnapshot = useCreateSnapshot();
    const [name, setName] = useState('');
    const [description, setDescription] = useState('');
    const [error, setError] = useState<string | null>(null);

    const handleCreate = (e: React.FormEvent) => {
        e.preventDefault();
        if (!name.trim() || createSnapshot.isPending) return;
        setError(null);
        createSnapshot.mutate({ name: name.trim(), description: description.trim() || undefined }, {
            onSuccess: () => {
                toast.success(`Snapshot "${name.trim()}" created`);
                onClose();
            },
            onError: (err) => {
                // A 403 already shows the permission toast (AuthGate)
                if (!isForbidden(err)) setError(failureReason(err, 'Could not create the snapshot'));
            },
        });
    };

    return (
        <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
            <DialogContent>
                <DialogHeader>
                    <DialogTitle>New Snapshot</DialogTitle>
                    <DialogDescription>
                        Marks the current state of your data so you can find it, or go back to it, later.
                        Changes waiting to be committed are committed first.
                    </DialogDescription>
                </DialogHeader>
                <form onSubmit={handleCreate} className="contents">
                    <DialogBody className="space-y-3">
                        <div className="space-y-1.5">
                            <Label htmlFor="snapshot-name">Name</Label>
                            <Input
                                id="snapshot-name"
                                placeholder="before-gedcom-import"
                                value={name}
                                autoFocus
                                onChange={(e) => setName(e.target.value)}
                            />
                            <p className="text-xs text-muted-foreground">No spaces; letters, numbers, dashes, dots and slashes.</p>
                        </div>
                        <div className="space-y-1.5">
                            <Label htmlFor="snapshot-description">Description</Label>
                            <Input
                                id="snapshot-description"
                                placeholder="Optional"
                                value={description}
                                onChange={(e) => setDescription(e.target.value)}
                            />
                        </div>
                        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
                    </DialogBody>
                    <DialogFooter>
                        <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
                        <Button type="submit" disabled={!name.trim() || createSnapshot.isPending}>
                            {createSnapshot.isPending && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}
                            Create
                        </Button>
                    </DialogFooter>
                </form>
            </DialogContent>
        </Dialog>
    );
}
