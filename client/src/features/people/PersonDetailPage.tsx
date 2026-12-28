import { useNavigate } from '@tanstack/react-router';
import { usePerson, useUpdatePerson, useDeleteAsset, useDeleteAssetPermanently, useAssets, useLinkAsset } from '@/shared/api/hooks';
import type { AssetListItem } from '@/shared/api/client';
import type { PersonDetail, TimelineEventItem } from '@/shared/api/people';
import { conflictOf, describeConflict, overwriteVersion, versionedFetch, type ConflictBody } from '@/shared/api/versions';
import { useEditBase } from '@/shared/api/useEditBase';
import { ConflictDialog } from '@/shared/components/ConflictDialog';
import { useSavePerson } from './useSavePerson';
import {
    beginNotebookSave, discardUnsavedNotebook, notebookKey, pendingNotebook, unsavedNotebook, useNotebookSaves,
} from '@/shared/store/notebookSaves';
import { AssetLightbox } from '@/features/assets/components/AssetLightbox';
import { AssetPickerDialog } from '@/features/assets/components/AssetPickerDialog';
import { CustomAvatar } from '@/shared/components/CustomAvatar';
import { loadAvatarCrop, saveAvatarCrop, clearAvatarCrop } from '@/shared/lib/avatarCrop';
import { assetType, primaryImageAsset } from '@/shared/lib/assets';
import { EventEditorDialog } from '@/features/people/components/EventEditorDialog';
import { RelationshipEditorDialog } from '@/features/people/components/RelationshipEditorDialog';
import { AvatarCropDialog } from '@/features/people/components/AvatarCropDialog';
import {
    Dialog as ConfirmDialog,
    DialogContent as ConfirmDialogContent,
    DialogHeader as ConfirmDialogHeader,
    DialogTitle as ConfirmDialogTitle,
    DialogDescription as ConfirmDialogDescription,
    DialogBody as ConfirmDialogBody,
    DialogFooter as ConfirmDialogFooter,
} from '@/shared/ui/dialog';
import { Badge } from '@/shared/ui/badge';
import { cn } from '@/shared/lib/cn';
import { CardMenu, CardPhotoActions } from '@/shared/components/CardActions';
import { PageShell } from '@/shared/components/layout/PageShell';
import { Skeleton } from '@/shared/ui/skeleton';
import { RestoreDialog } from '@/shared/components/RestoreDialog';
import { actionKeys } from '@/shared/lib/returnFocus';
import { summarizePerson } from '@/shared/lib/personSnapshot';
import type { GitCommitSummary } from '@/shared/api/git';
import { PersonHistoryTab } from '@/features/people/components/PersonHistoryTab';
import { Button } from '@/shared/ui/button';
import { Input } from '@/shared/ui/input';
import {
    Sunrise, Sunset, FileText, Plus, BookOpen, PanelRight,
    Pencil, X, Check, UserPlus, Star, Upload, Trash2, Crop, Link2,
    Lock, LockOpen, GitBranch, Globe,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import type { MilkdownEditorHandle } from '@/shared/components/MilkdownEditor';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { isForbidden, toastFailure } from '@/shared/lib/errorToast';
import { useIsGuest, usePermissions } from '@/shared/api/auth';
import { ApiError, failureReason } from '@/shared/api/errors';
import { useBreakpoint } from '@/shared/lib/breakpoint';
import { PersonTimeline } from './components/PersonTimeline';
import { PersonPanels, INITIAL_PERSON_VIEW, type PersonView } from './components/PersonPanels';
import { OverlaySlot } from './components/OverlaySlot';
import { yearsOnMap } from './yearsOnMap';
import { useFocalStore } from '@/shared/store/focalStore';
import { showPersonOnMap } from '@/features/map/showPersonOnMap';
import { NotebookPane } from './components/NotebookPane';
import { RelationshipSection } from './components/RelationshipSection';
import { SpouseSection } from './components/SpouseSection';

const SEX_OPTIONS = ['M', 'F', 'I', 'U'] as const;
const SEX_LABELS: Record<string, string> = { M: 'Male', F: 'Female', I: 'Intersex', U: 'Unknown' };
/** The person page's back link (PageShell `back`). */
const PEOPLE_BACK = { label: 'People', to: '/people' } as const;

interface NotebookEdit {
    /** The person. */
    id: string;
    /** The text of a failed save that this edit holds: discarding the edit discards it. */
    unsaved?: ReturnType<typeof unsavedNotebook>;
}

type CropArea = { x: number; y: number; width: number; height: number };

export function PersonDetailPage({ id }: { id: string }) {
    const navigate = useNavigate();
    const { data: person, isLoading, isError, error } = usePerson(id);
    const updatePerson = useUpdatePerson();
    const { savePerson, me } = useSavePerson();
    const { canEdit, isAdmin } = usePermissions();
    const isGuest = useIsGuest();
    const queryClient = useQueryClient();
    const { data: allAssetsData } = useAssets();
    const assetMetaMap = useMemo(() => {
        const map = new Map<string, AssetListItem>();
        for (const a of allAssetsData?.assets ?? []) map.set(a.filename, a);
        return map;
    }, [allAssetsData]);

    // What shows below the desktop width: the open tab or drawer (§6.5.1)
    const breakpoint = useBreakpoint();
    const [view, setView] = useState<PersonView>(INITIAL_PERSON_VIEW);
    const contextButtonRef = useRef<HTMLButtonElement>(null);

    // Inline editing state
    const [editingName, setEditingName] = useState(false);
    const [editFirstName, setEditFirstName] = useState('');
    const [editLastName, setEditLastName] = useState('');
    const [editingSex, setEditingSex] = useState(false);
    const [addingTag, setAddingTag] = useState(false);
    const [newTag, setNewTag] = useState('');

    // Dialog state
    const [eventDialogOpen, setEventDialogOpen] = useState(false);
    const [editingEventIndex, setEditingEventIndex] = useState<number | undefined>(undefined);
    const [eventInitialType, setEventInitialType] = useState<string | undefined>(undefined);
    const [relationshipDialogOpen, setRelationshipDialogOpen] = useState(false);

    // Notebook editing state
    // The open notebook edit. It names its person: this page is reused when moving to a relative,
    // and a draft must not be theirs for even one render (the editor reads its text when it is
    // created). The ref is for saves, which can end after the edit they came from.
    const [notebookEdit, setNotebookEditState] = useState<NotebookEdit | null>(null);
    const notebookEditRef = useRef<NotebookEdit | null>(null);
    const setNotebookEdit = (edit: NotebookEdit | null) => { notebookEditRef.current = edit; setNotebookEditState(edit); };
    const editingNotebook = notebookEdit?.id === id;
    const [notebookContent, setNotebookContentState] = useState('');
    const notebookContentRef = useRef('');
    const setNotebookContent = (markdown: string) => { notebookContentRef.current = markdown; setNotebookContentState(markdown); };
    const unsavedKey = notebookKey(me, id);
    const savingNotebook = useNotebookSaves(s => s.saving[unsavedKey]);
    const [notebookDraftVersion, setNotebookDraftVersion] = useState(0);
    const notebookEditorRef = useRef<MilkdownEditorHandle>(null);
    // Optimistic concurrency (§5.5): the version the notebook edit started from
    const notebookBase = useEditBase('person', () => id);
    const [notebookConflict, setNotebookConflict] = useState<{ body: ConflictBody<PersonDetail>; mine: string } | null>(null);

    // Drag state for asset upload
    const [isDragOver, setIsDragOver] = useState(false);

    // Asset panel state
    const [lightboxAsset, setLightboxAsset] = useState<string | null>(null);
    // Moves into the tablet's drawer and back, so the lightbox is never remounted by a turn
    const [lightboxHost] = useState(() => document.createElement('div'));
    const [deleteConfirmAsset, setDeleteConfirmAsset] = useState<string | null>(null);
    const fileInputRef = useRef<HTMLInputElement | null>(null);
    const deleteAssetMutation = useDeleteAsset();
    const deleteAssetPermanentlyMutation = useDeleteAssetPermanently();
    const linkAsset = useLinkAsset();
    const [assetPickerOpen, setAssetPickerOpen] = useState(false);
    const [showCropDialog, setShowCropDialog] = useState(false);
    /** The version the Restore dialog asks about. */
    const [restoring, setRestoring] = useState<GitCommitSummary | null>(null);
    const [avatarCrop, setAvatarCrop] = useState<CropArea | null>(null);

    // Reset all editing state when navigating to a different person
    useEffect(() => {
        setEditingName(false);
        setEditingSex(false);
        setAddingTag(false);
        setNewTag('');
        setEventDialogOpen(false);
        setEditingEventIndex(undefined);
        setEventInitialType(undefined);
        setRelationshipDialogOpen(false);
        notebookEditRef.current = null;
        setNotebookEditState(null);
        setNotebookConflict(null);
        setLightboxAsset(null);
        setShowCropDialog(false);
        setRestoring(null);
        setAvatarCrop(loadAvatarCrop(id));
        // A person opens on their Profile, with the drawer closed; the context tab is kept
        setView(v => ({ ...INITIAL_PERSON_VIEW, contextTab: v.contextTab }));
        // Also when the page closes: a save that ends later has no editor to report to
        return () => { notebookEditRef.current = null; };
    }, [id]);


    if (isLoading) {
        return (
            <PageShell title="Person" back={PEOPLE_BACK}>
                <div className="p-6 space-y-4">
                    <div className="flex items-center gap-4">
                        <Skeleton className="h-20 w-20 rounded-full" />
                        <div className="space-y-2">
                            <Skeleton className="h-6 w-48" />
                            <Skeleton className="h-4 w-32" />
                        </div>
                    </div>
                </div>
            </PageShell>
        );
    }

    if (isError || !person) {
        const notFound = error instanceof ApiError && error.status === 404;
        return (
            <PageShell title={notFound ? 'Person not found' : 'Person'} back={PEOPLE_BACK}>
                <div className="p-8 text-center text-muted-foreground">
                    {notFound ? 'Person not found.' : 'Failed to load person data.'}
                </div>
            </PageShell>
        );
    }

    const primaryName = person.names?.[0];
    const firstName = primaryName?.first || primaryName?.given || '';
    const lastName = primaryName?.last || primaryName?.surname || '';
    const displayName = `${firstName} ${lastName}`.trim() || 'Unknown';
    const timeline = person.timeline ?? [];
    const computed = person._computed ?? { currentSpouse: null, siblings: [], children: [], allSpouses: [] };
    const tags = person.tags ?? [];

    // Derive birth/death dates from events
    const events = (person.events ?? []) as Array<Record<string, unknown>>;
    const birthDate = events.find((e) => e.type === 'birth')?.date as string | undefined;
    const deathDate = events.find((e) => e.type === 'death')?.date as string | undefined;

    const allAssets = (person.assets ?? []) as string[];
    const primaryPhoto = primaryImageAsset(allAssets);

    const parentIds = person.relationships?.parents ?? [];
    const spouses = computed.allSpouses ?? [];
    const childIds = computed.children ?? [];
    const siblingIds = computed.siblings ?? [];

    const hasRelationships = parentIds.length > 0 || spouses.length > 0 || childIds.length > 0 || siblingIds.length > 0;

    // --- Name editing ---
    const startEditName = () => {
        setEditFirstName(firstName);
        setEditLastName(lastName);
        setEditingName(true);
    };

    const saveNameEdit = () => {
        const updatedNames = person.names ? [...person.names] : [];
        if (updatedNames.length > 0) {
            updatedNames[0] = {
                ...updatedNames[0],
                given: editFirstName.trim(),
                first: editFirstName.trim(),
                surname: editLastName.trim(),
                last: editLastName.trim(),
            };
        } else {
            updatedNames.push({ given: editFirstName.trim(), surname: editLastName.trim(), primary: true });
        }
        savePerson(id, { names: updatedNames }, { success: 'Name updated.', failure: 'Failed to update name.', subject: displayName });
        setEditingName(false);
    };

    const cancelNameEdit = () => setEditingName(false);

    // --- Sex editing ---
    const saveSex = (newSex: string) => {
        setEditingSex(false);
        savePerson(id, { sex: newSex }, { success: 'Sex updated.', failure: 'Failed to update sex.', subject: displayName });
    };

    // --- Private flag (§6.14) ---
    const togglePrivate = () => {
        const next = !person?.private;
        savePerson(id, { private: next }, {
            success: next ? 'Marked private: hidden from guests.' : 'No longer private.',
            failure: 'Failed to change privacy.',
            subject: displayName,
        });
    };

    // --- Tag editing ---
    const addTag = () => {
        const tag = newTag.trim();
        if (!tag) return;
        if (tags.includes(tag)) { toast.error('Tag already exists.'); return; }
        const updated = [...tags, tag];
        savePerson(id, { tags: updated }, { success: 'Tag added.', failure: 'Failed to add tag.', subject: displayName });
        setNewTag('');
        setAddingTag(false);
    };

    const removeTag = (tag: string) => {
        const updated = tags.filter((t: string) => t !== tag);
        savePerson(id, { tags: updated }, { success: 'Tag removed.', failure: 'Failed to remove tag.', subject: displayName });
    };

    // --- Notebook editing ---
    const savedNotebook = savingNotebook?.text ?? person.scrapbook_md ?? '';

    const startEditNotebook = () => {
        const pending = pendingNotebook(unsavedKey);
        setNotebookContent(pending?.text ?? savedNotebook);
        notebookBase.reset(pending ? pending.base.get() : person._version);
        setNotebookEdit({ id, unsaved: pending === unsavedNotebook(unsavedKey) ? pending : undefined });
        setNotebookDraftVersion(v => v + 1);
    };

    // The editor stays open until the save succeeds, so a failed save never loses the text
    const saveNotebook = async () => {
        // The page's copy trails the editor by Milkdown's onChange debounce
        const latestNotebook = () => notebookEditorRef.current?.getMarkdown() ?? notebookContentRef.current;
        const latest = latestNotebook();
        const edit = notebookEditRef.current;
        setNotebookContent(latest);
        const save = beginNotebookSave(unsavedKey, id, latest, notebookBase.get());
        try {
            // Not mutate's callbacks: they are dropped when another save starts or the page closes
            const send = () => updatePerson.mutateAsync({ id, updates: { scrapbook_md: latest }, baseVersion: save.baseVersion });
            await send().catch((error) => {
                const current = conflictOf<PersonDetail>(error)?.current;
                const base = save.baseVersion();
                if (!current?._version || !save.continueFrom(current.scrapbook_md ?? '', current._version)) throw error;
                // An edit from the same version, also one opened since, goes on from there too
                if (notebookBase.get() === base) notebookBase.reset(current._version);
                return send();
            });
            save.succeeded();
            toast.success('Notebook saved.');
            // Only this edit is done, and only if nothing was typed since
            if (notebookEditRef.current !== edit) return;
            setNotebookConflict(null);
            if (latestNotebook() === latest) setNotebookEdit(null);
        } catch (error) {
            const kept = save.failed();
            const body = conflictOf<PersonDetail>(error);
            const stillOpen = notebookEditRef.current === edit;
            if (stillOpen && edit && kept) edit.unsaved = kept;
            if (body && stillOpen) setNotebookConflict({ body, mine: latest });
            else if (stillOpen) toastFailure('Failed to save notebook.', error);
            else if (kept) toastFailure(`Failed to save ${displayName}'s notebook. Your text is kept: Edit there opens it again.`, error);
        }
    };

    const overwriteNotebook = () => {
        if (!notebookConflict) return;
        notebookBase.reset(overwriteVersion(notebookConflict.body));
        saveNotebook();
    };

    const discardNotebookEdit = () => {
        const unsaved = notebookEditRef.current?.unsaved;
        if (unsaved) discardUnsavedNotebook(unsavedKey, unsaved);
        setNotebookEdit(null);
    };

    const keepTheirNotebook = () => {
        // The person query was refetched after the 409, so the read-only view shows theirs
        setNotebookConflict(null);
        discardNotebookEdit();
    };

    // --- Asset upload (shared by drag-drop and file dialog) ---
    const uploadFiles = async (files: File[]) => {
        if (files.length === 0) return;
        // Sequential uploads to avoid read-modify-write races on person.assets[]
        const results: Array<{ ok: boolean; name: string; error?: string }> = [];
        for (const file of files) {
            const formData = new FormData();
            formData.append('file', file);
            try {
                await versionedFetch('person', id, `/api/people/${encodeURIComponent(id)}/media`, { method: 'PUT', body: formData });
                results.push({ ok: true, name: file.name });
            } catch (error) {
                // A 403 is already toasted (AuthGate)
                if (isForbidden(error)) continue;
                results.push({ ok: false, name: file.name, error: failureReason(error, 'Upload failed') });
            }
        }
        const failed = results.filter(r => !r.ok);
        const succeeded = results.filter(r => r.ok);
        if (succeeded.length > 0) {
            toast.success(succeeded.length === 1 ? 'Asset uploaded.' : `${succeeded.length} assets uploaded.`);
            queryClient.invalidateQueries({ queryKey: ['person', id] });
            queryClient.invalidateQueries({ queryKey: ['assets'] });
        }
        for (const f of failed) toast.error(`Failed to upload "${f.name}": ${f.error}`);
    };

    const handleDrop = async (e: React.DragEvent) => {
        e.preventDefault();
        setIsDragOver(false);
        const files = Array.from(e.dataTransfer.files ?? []);
        if (files.length > 0) uploadFiles(files);
    };

    const handleFileInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
        const files = Array.from(e.target.files ?? []);
        if (files.length > 0) uploadFiles(files);
        e.target.value = '';
    };

    // Set an asset as primary (first in the assets array)
    const handleSetPrimary = (filename: string) => {
        const currentAssets = (person.assets ?? []) as string[];
        if (currentAssets[0] === filename) return;
        const updated = [filename, ...currentAssets.filter((a) => a !== filename)];
        savePerson(id, { assets: updated }, {
            success: 'Primary photo updated.',
            failure: 'Failed to update primary photo.',
            subject: displayName,
            onSuccess: () => {
                clearAvatarCrop(id);
                setAvatarCrop(null);
            },
        });
    };

    // Delete an asset — open confirmation dialog
    const handleDeleteAsset = (filename: string) => {
        setDeleteConfirmAsset(filename);
    };

    const handleConfirmDeleteAsset = () => {
        if (!deleteConfirmAsset) return;
        const filename = deleteConfirmAsset;
        const currentAssets = (person.assets as string[]);
        const idx = currentAssets.indexOf(filename);
        const nextAsset = currentAssets[idx + 1] ?? currentAssets[idx - 1] ?? null;
        setDeleteConfirmAsset(null);
        deleteAssetMutation.mutate(
            { personId: id, filename },
            {
                onSuccess: () => {
                    toast.success('Removed from profile.');
                    if (lightboxAsset === filename) setLightboxAsset(nextAsset);
                },
                onError: (error) => toastFailure('Failed to remove asset.', error),
            }
        );
    };

    const handleDeleteFileEntirely = () => {
        if (!deleteConfirmAsset) return;
        const filename = deleteConfirmAsset;
        const currentAssets = (person.assets as string[]);
        const idx = currentAssets.indexOf(filename);
        const nextAsset = currentAssets[idx + 1] ?? currentAssets[idx - 1] ?? null;
        setDeleteConfirmAsset(null);
        deleteAssetPermanentlyMutation.mutate(
            { personId: id, filename },
            {
                onSuccess: (result) => {
                    if (result.fileDeleted) {
                        toast.success(`${filename} deleted.`);
                    } else {
                        toast.success('Removed from profile. File kept — still referenced elsewhere.');
                    }
                    if (lightboxAsset === filename) setLightboxAsset(nextAsset);
                },
                onError: (error) => toastFailure('Failed to delete asset.', error),
            }
        );
    };

    // Open the event editor for a specific event type (or to edit an existing event)
    const openEventDialog = (type?: string, eventIndex?: number) => {
        setEditingEventIndex(eventIndex);
        setEventInitialType(type);
        setEventDialogOpen(true);
    };

    // --- Event editor ---
    const openAddEvent = () => { openEventDialog(); };

    const openEditEvent = (timelineItem: TimelineEventItem) => {
        const rawEvent = timelineItem.data;
        const idx = events.findIndex((e) => JSON.stringify(e) === JSON.stringify(rawEvent));
        if (idx < 0) return;
        openEventDialog(rawEvent.type as string, idx);
    };

    const existingEvent = editingEventIndex !== undefined ? events[editingEventIndex] : undefined;

    const photoLightbox = lightboxAsset && (
        <AssetLightbox
            filename={lightboxAsset}
            allFilenames={allAssets}
            assetData={assetMetaMap.get(lightboxAsset)}
            onClose={() => setLightboxAsset(null)}
            onNavigate={(fn) => setLightboxAsset(fn)}
            onDeleteRequest={canEdit ? (fn) => handleDeleteAsset(fn) : undefined}
            overlayContent={lightboxAsset === primaryPhoto && canEdit ? (
                <div className="absolute bottom-6 left-1/2 -translate-x-1/2 flex items-center gap-3 bg-black/60 backdrop-blur-sm rounded-full px-4 py-2">
                    <div className="flex items-center gap-1.5 text-white text-xs whitespace-nowrap">
                        <Star className="h-3.5 w-3.5 text-yellow-400 fill-yellow-400" />
                        <span>Primary photo</span>
                    </div>
                    <div className="w-px h-4 bg-white/30" />
                    <button type="button"
                        onClick={() => { setLightboxAsset(null); setShowCropDialog(true); }}
                        className="whitespace-nowrap flex items-center gap-1.5 text-white/80 text-xs hover:text-white transition-colors">
                        <Crop className="h-3.5 w-3.5" />
                        <span>Crop avatar</span>
                    </button>
                </div>
            ) : undefined}
        />
    );

    const overlays = (
        <>
        {/* Out of the panels, so the avatar's upload works whichever of them are showing */}
        <input
            ref={fileInputRef}
            type="file"
            accept="image/*,.pdf,.txt,.md"
            multiple
            className="hidden"
            onChange={handleFileInputChange}
        />

        {/* Link existing assets picker */}
        <AssetPickerDialog
            open={assetPickerOpen}
            onOpenChange={setAssetPickerOpen}
            onConfirm={(filenames) => {
                Promise.all(
                    filenames.map(fn => linkAsset.mutateAsync({ personId: id, filename: fn }))
                ).then(() => {
                    toast.success(filenames.length === 1 ? '1 asset linked.' : `${filenames.length} assets linked.`);
                }).catch((error) => {
                    toastFailure('Some assets could not be linked.', error);
                });
            }}
            excludeFilenames={person?.assets as string[] ?? []}
            title="Link Existing Assets"
        />

        <OverlaySlot host={lightboxHost} />
        {photoLightbox && createPortal(photoLightbox, lightboxHost)}

        {/* Dialogs */}
        <EventEditorDialog
            isOpen={eventDialogOpen}
            onClose={() => { setEventDialogOpen(false); setEditingEventIndex(undefined); setEventInitialType(undefined); }}
            personId={id}
            personChip={{ id, name: displayName }}
            existingEvent={existingEvent}
            existingEventIndex={editingEventIndex}
            currentEvents={events}
            currentSpouseId={computed.currentSpouse?.id}
            initialEventType={eventInitialType as Parameters<typeof EventEditorDialog>[0]['initialEventType']}
        />
        <RelationshipEditorDialog
            isOpen={relationshipDialogOpen}
            onClose={() => setRelationshipDialogOpen(false)}
            personId={id}
            currentParents={person.relationships?.parents ?? []}
            currentChildIds={childIds}
            allSpouses={spouses}
            currentEvents={events}
            siblings={computed.siblings ?? []}
        />

        <ConflictDialog
            open={!!notebookConflict}
            subject={`${displayName}'s notebook`}
            changedBy={notebookConflict ? describeConflict(notebookConflict.body, { me }) : ''}
            theirs={notebookConflict?.body.current?.scrapbook_md ?? ''}
            mine={notebookConflict?.mine ?? ''}
            busy={updatePerson.isPending}
            onOverwrite={overwriteNotebook}
            onKeepTheirs={keepTheirNotebook}
            onClose={() => setNotebookConflict(null)}
        />

        {/* Avatar crop dialog — triggered from lightbox on primary image */}
        {showCropDialog && !!primaryPhoto && (
            <AvatarCropDialog
                imageSrc={`/assets/${primaryPhoto}`}
                onConfirm={(area) => {
                    saveAvatarCrop(id, area);
                    setAvatarCrop(area);
                    setShowCropDialog(false);
                }}
                onCancel={() => setShowCropDialog(false)}
            />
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

        {/* Asset remove confirmation */}
        <ConfirmDialog open={!!deleteConfirmAsset} onOpenChange={(o) => !o && setDeleteConfirmAsset(null)}>
            <ConfirmDialogContent size="fit">
                <ConfirmDialogHeader>
                    <ConfirmDialogTitle>Remove Asset</ConfirmDialogTitle>
                    <ConfirmDialogDescription>
                        What would you like to do with <span className="font-mono text-xs">{deleteConfirmAsset}</span>?
                    </ConfirmDialogDescription>
                </ConfirmDialogHeader>
                <ConfirmDialogBody className="space-y-2 text-sm text-muted-foreground">
                    <p><strong className="text-foreground">Remove from profile</strong> — unlinks the file from this person. It stays in the asset gallery.</p>
                    {isAdmin && <p><strong className="text-foreground">Delete asset</strong> — permanently removes the file from disk.</p>}
                </ConfirmDialogBody>
                <ConfirmDialogFooter>
                    <Button variant="outline" size="sm" onClick={() => setDeleteConfirmAsset(null)}>Cancel</Button>
                    <Button
                        variant="outline"
                        size="sm"
                        onClick={handleConfirmDeleteAsset}
                        disabled={deleteAssetMutation.isPending || deleteAssetPermanentlyMutation.isPending}
                    >
                        {deleteAssetMutation.isPending ? 'Removing…' : 'Remove from profile'}
                    </Button>
                    {isAdmin && <Button
                        variant="destructive"
                        size="sm"
                        onClick={handleDeleteFileEntirely}
                        disabled={deleteAssetMutation.isPending || deleteAssetPermanentlyMutation.isPending}
                    >
                        {deleteAssetPermanentlyMutation.isPending ? 'Deleting…' : 'Delete asset'}
                    </Button>}
                </ConfirmDialogFooter>
            </ConfirmDialogContent>
        </ConfirmDialog>
        </>
    );

    const identity = (
        // Keyed by person: moving to a relative starts at the top
        <div key={id} className="min-h-0 flex-1 overflow-y-auto p-4 space-y-6">
            {/* Avatar + Name */}
            <div className="flex flex-col items-center text-center gap-3 pt-2">
                <AvatarButton
                    label={primaryPhoto ? 'View photo' : 'Upload a photo'}
                    onClick={primaryPhoto ? () => setLightboxAsset(primaryPhoto) : canEdit ? () => fileInputRef.current?.click() : undefined}
                    upload={!primaryPhoto}
                >
                    <CustomAvatar
                        firstName={primaryName?.given ?? firstName}
                        lastName={primaryName?.surname ?? lastName}
                        photoFilename={primaryPhoto}
                        className="h-20 w-20 text-2xl"
                        cropData={avatarCrop}
                        sex={person.sex}
                    />
                </AvatarButton>
                <div className="w-full">
                    {editingName ? (
                        <div className="space-y-2">
                            <Input
                                value={editFirstName}
                                onChange={(e) => setEditFirstName(e.target.value)}
                                placeholder="First name"
                                className="text-center md:h-7"
                                onKeyDown={(e) => {
                                    if (e.key === 'Enter') saveNameEdit();
                                    if (e.key === 'Escape') cancelNameEdit();
                                }}
                                autoFocus
                            />
                            <Input
                                value={editLastName}
                                onChange={(e) => setEditLastName(e.target.value)}
                                placeholder="Last name"
                                className="text-center md:h-7"
                                onKeyDown={(e) => {
                                    if (e.key === 'Enter') saveNameEdit();
                                    if (e.key === 'Escape') cancelNameEdit();
                                }}
                            />
                            <div className="flex gap-1 justify-center">
                                <Button size="sm" className="h-6 px-2 text-xs" aria-label="Save name" onClick={saveNameEdit}>
                                    <Check className="h-3 w-3" />
                                </Button>
                                <Button size="sm" variant="outline" className="h-6 px-2 text-xs" aria-label="Cancel" onClick={cancelNameEdit}>
                                    <X className="h-3 w-3" />
                                </Button>
                            </div>
                        </div>
                    ) : (
                        <button
                            disabled={!canEdit}
                            onClick={startEditName}
                            className="group flex items-center justify-center gap-1 w-full"
                            title="Click to edit name"
                        >
                            {/* Not a heading: the name is the page's h1, in the top bar */}
                            <span className="text-xl font-bold tracking-tight">{displayName}</span>
                            {canEdit && <Pencil className="h-3.5 w-3.5 text-muted-foreground reveal-on-hover" />}
                        </button>
                    )}
                    {person.names?.length > 1 && !editingName && (
                        <p className="text-sm text-muted-foreground mt-0.5">
                            {person.names.slice(1).map((n: typeof primaryName) => `${n?.first || n?.given || ''} ${n?.last || n?.surname || ''}`.trim()).join(', ')}
                        </p>
                    )}
                </div>
            </div>

            {/* Vital dates + sex */}
            <div className="space-y-2 border-t border-border pt-4">
                <div className="flex items-center gap-2 text-sm">
                    {editingSex ? (
                        <div className="flex gap-1.5 flex-wrap">
                            {SEX_OPTIONS.map((s) => (
                                <button
                                    key={s}
                                    onClick={() => saveSex(s)}
                                    className={`px-2 py-0.5 rounded text-xs font-medium border transition-colors ${
                                        person.sex === s
                                            ? 'bg-primary text-primary-foreground border-primary'
                                            : 'border-border hover:bg-muted'
                                    }`}
                                >
                                    {SEX_LABELS[s]}
                                </button>
                            ))}
                            <button
                                aria-label="Cancel"
                                onClick={() => setEditingSex(false)}
                                className="p-0.5 rounded hover:bg-muted"
                            >
                                <X className="h-3 w-3 text-muted-foreground" />
                            </button>
                        </div>
                    ) : (
                        <button
                            disabled={!canEdit}
                            onClick={() => setEditingSex(true)}
                            className="group flex items-center gap-1"
                            title="Click to edit sex"
                        >
                            <Badge variant="outline" className="text-xs px-1.5">{SEX_LABELS[person.sex ?? 'U']}</Badge>
                            {canEdit && <Pencil className="h-3 w-3 text-muted-foreground reveal-on-hover" />}
                        </button>
                    )}
                    {(canEdit || person.private) && (
                        <button
                            type="button"
                            disabled={!canEdit}
                            onClick={togglePrivate}
                            aria-pressed={!!person.private}
                            aria-label={person.private ? 'Private: hidden from guests' : 'Mark private'}
                            title={person.private ? 'Private: hidden from guests. Click to make public.' : 'Mark private (hide from guests)'}
                            className={cn(
                                'ml-auto flex items-center justify-center gap-1 rounded px-1.5 py-0.5 text-xs transition-colors',
                                person.private ? 'bg-amber-500/15 text-amber-700 dark:text-amber-400' : 'text-muted-foreground hover:bg-muted',
                            )}
                        >
                            {person.private ? <Lock className="h-3 w-3" /> : <LockOpen className="h-3 w-3" />}
                            {person.private && 'Private'}
                        </button>
                    )}
                </div>
                {birthDate ? (
                    <button
                        className="group flex items-center gap-2 text-sm text-muted-foreground hover:text-foreground transition-colors"
                        disabled={!canEdit}
                        onClick={() => { openEventDialog('birth', events.findIndex((e) => e.type === 'birth')); }}
                        title="Edit birth event"
                    >
                        <Sunrise className="h-4 w-4 shrink-0" />
                        <span>b. {birthDate}</span>
                        {canEdit && <Pencil className="h-3 w-3 reveal-on-hover" />}
                    </button>
                ) : canEdit && (
                    <button
                        className="flex items-center gap-2 text-sm text-muted-foreground/50 hover:text-muted-foreground transition-colors"
                        onClick={() => openEventDialog('birth')}
                        title="Add birth event"
                    >
                        <Sunrise className="h-4 w-4 shrink-0" />
                        <span>Add birth date</span>
                        <Plus className="h-3 w-3" />
                    </button>
                )}
                {deathDate ? (
                    <button
                        className="group flex items-center gap-2 text-sm text-muted-foreground hover:text-foreground transition-colors"
                        disabled={!canEdit}
                        onClick={() => { openEventDialog('death', events.findIndex((e) => e.type === 'death')); }}
                        title="Edit death event"
                    >
                        <Sunset className="h-4 w-4 shrink-0" />
                        <span>d. {deathDate}</span>
                        {canEdit && <Pencil className="h-3 w-3 reveal-on-hover" />}
                    </button>
                ) : canEdit && (
                    <button
                        className="flex items-center gap-2 text-sm text-muted-foreground/50 hover:text-muted-foreground transition-colors"
                        onClick={() => openEventDialog('death')}
                        title="Add death event"
                    >
                        <Sunset className="h-4 w-4 shrink-0" />
                        <span>Add death date</span>
                        <Plus className="h-3 w-3" />
                    </button>
                )}
            </div>

            {/* Relationships */}
            <div className="space-y-3 border-t border-border pt-4">
                {hasRelationships && (
                    <>
                        <RelationshipSection title="Parents" ids={parentIds.map((p) => p.id)} />
                        <SpouseSection spouses={spouses} />
                        <RelationshipSection title="Children" ids={childIds} />
                        <RelationshipSection title="Siblings" ids={siblingIds} />
                    </>
                )}
                {canEdit && <Button
                    variant="outline"
                    size="sm"
                    className="w-full gap-1.5 text-xs"
                    {...actionKeys('Manage Relationships')}
                    onClick={() => setRelationshipDialogOpen(true)}
                >
                    <UserPlus className="h-3.5 w-3.5" />
                    Manage Relationships
                </Button>}
            </div>

            {/* Tags */}
            <div className="space-y-2 border-t border-border pt-4">
                <h3 className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">Tags</h3>
                <div className="flex flex-wrap gap-1.5">
                    {tags.map((tag: string) => (
                        <div key={tag} className="group flex items-center gap-0.5">
                            <Badge variant="secondary" className="text-xs pr-1">{tag}</Badge>
                            {canEdit && <button
                                onClick={() => removeTag(tag)}
                                className="reveal-on-hover hover:text-destructive"
                                aria-label={`Remove tag ${tag}`}
                            >
                                <X className="h-3 w-3" />
                            </button>}
                        </div>
                    ))}
                    {addingTag ? (
                        <div className="flex items-center gap-1">
                            <Input
                                value={newTag}
                                onChange={(e) => setNewTag(e.target.value)}
                                onKeyDown={(e) => {
                                    if (e.key === 'Enter') addTag();
                                    if (e.key === 'Escape') { setAddingTag(false); setNewTag(''); }
                                }}
                                placeholder="tag"
                                className="h-8 w-28 md:h-6 md:w-20 md:text-xs"
                                autoFocus
                            />
                            <button aria-label="Add tag" onClick={addTag} className="hover:text-primary">
                                <Check className="h-3 w-3" />
                            </button>
                            <button aria-label="Cancel" onClick={() => { setAddingTag(false); setNewTag(''); }}>
                                <X className="h-3 w-3 text-muted-foreground" />
                            </button>
                        </div>
                    ) : canEdit && (
                        <button
                            onClick={() => setAddingTag(true)}
                            className="text-xs text-muted-foreground hover:text-foreground flex items-center gap-0.5 px-1.5 py-0.5 rounded border border-dashed border-border hover:border-primary transition-colors"
                        >
                            <Plus className="h-3 w-3" /> Add
                        </button>
                    )}
                </div>
            </div>
        </div>
    );

    const assetsPane = (
        <>
            {canEdit && <>
            {/* Upload zone */}
            <div
                className={`rounded-lg border-2 border-dashed transition-colors mb-2 flex flex-col items-center justify-center gap-2 py-4 text-xs text-muted-foreground ${
                    isDragOver ? 'border-primary bg-primary/5' : 'border-border hover:border-muted-foreground/40'
                }`}
                onDragOver={(e) => { e.preventDefault(); setIsDragOver(true); }}
                onDragLeave={() => setIsDragOver(false)}
                onDrop={handleDrop}
            >
                <Upload className="h-5 w-5 opacity-50" />
                <span>{isDragOver ? 'Drop to upload' : 'Drop files here'}</span>
                <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="px-2.5 py-1 rounded border border-border text-xs hover:bg-muted transition-colors"
                >
                    Browse files
                </button>
            </div>
            {/* Link existing assets */}
            <button
                type="button"
                {...actionKeys('Search existing assets')}
                onClick={() => setAssetPickerOpen(true)}
                className="w-full mb-3 flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded-md border border-border text-xs text-muted-foreground hover:bg-muted hover:text-foreground transition-colors"
            >
                <Link2 className="h-3.5 w-3.5" /> Search existing assets
            </button>
            </>}
            {allAssets.length > 0 ? (
                <div className="grid grid-cols-2 gap-2">
                    {allAssets.map((asset) => {
                        const type = assetType(asset);
                        const isImage = type === 'image';
                        const isPrimary = asset === primaryPhoto;
                        const isDoc = type === 'pdf' || type === 'text' || type === 'markdown';
                        const assetMeta = assetMetaMap.get(asset)?.metadata;
                        const caption = assetMeta?.description;
                        const assetDisplayName = assetMeta?.name
                            ? assetMeta.name
                            : (() => { const dot = asset.lastIndexOf('.'); return (dot > 0 ? asset.slice(0, dot) : asset).replace(/[_-]/g, ' '); })();
                        const actions = canEdit ? [
                            // Images only, not already primary
                            ...(isImage && !isPrimary ? [{ label: 'Set as primary photo', icon: Star, onClick: () => { void handleSetPrimary(asset); } }] : []),
                            { label: 'Remove from profile', icon: Trash2, destructive: true, onClick: () => { void handleDeleteAsset(asset); } },
                        ] : [];
                        return (
                        <div key={asset} className="min-w-0">
                        <div className="group relative aspect-square rounded-lg bg-muted border border-border overflow-hidden">
                            {isImage ? (
                                <img
                                    src={`/assets/${asset}`}
                                    alt={assetDisplayName}
                                    className="object-contain w-full h-full"
                                    loading="lazy"
                                />
                            ) : (
                                <div className="flex flex-col items-center justify-center w-full h-full gap-2 px-2">
                                    <FileText className="h-8 w-8 text-muted-foreground" />
                                    <span className="text-[10px] text-muted-foreground text-center break-all leading-tight">{assetDisplayName}</span>
                                    <span className="text-[9px] uppercase tracking-wide text-muted-foreground/60 font-medium">
                                        {type === 'pdf' ? 'PDF' : type === 'markdown' ? 'Markdown' : 'Text'}
                                    </span>
                                </div>
                            )}
                            {/* Primary badge — only for images */}
                            {isPrimary && (
                                <div className="absolute top-1 left-1 bg-primary/80 text-primary-foreground rounded px-1 py-0.5 text-[10px] font-medium flex items-center gap-0.5">
                                    <Star className="h-2.5 w-2.5" /> Primary
                                </div>
                            )}
                            {/* Caption overlay */}
                            {!!caption && (
                                <div className="absolute bottom-0 left-0 right-0 bg-black/60 px-1.5 py-0.5 pointer-events-none">
                                    <p className="text-[9px] text-white truncate">{caption}</p>
                                </div>
                            )}
                            <CardPhotoActions openLabel={isDoc ? 'View document' : 'View full size'} onOpen={() => setLightboxAsset(asset)} actions={actions} />
                        </div>
                        {actions.length > 0 && (
                            <div className="flex items-center justify-end gap-1 mouse:hidden">
                                {/* A document's tile already shows its name */}
                                {isImage && <p className="min-w-0 flex-1 truncate text-xs text-muted-foreground">{assetDisplayName}</p>}
                                <CardMenu subject={assetDisplayName} actions={actions} />
                            </div>
                        )}
                        </div>
                        );
                    })}
                </div>
            ) : (
                <div className="text-center text-muted-foreground text-sm py-4">No assets yet</div>
            )}
        </>
    );

    const notebookPane = (
        <NotebookPane
            editorRef={notebookEditorRef}
            editing={editingNotebook}
            draft={notebookContent}
            saved={savedNotebook}
            canEdit={canEdit}
            // A new editor for each person, each edit, and whenever the saved text changes
            editorKey={`${id}:${editingNotebook ? notebookDraftVersion : `saved:${savedNotebook}`}`}
            onDraftChange={setNotebookContent}
            onHandOver={(markdown) => {
                if (markdown === notebookContent) return;
                setNotebookContent(markdown);
                setNotebookDraftVersion(v => v + 1);
            }}
            onEdit={startEditNotebook}
            onSave={saveNotebook}
            onCancel={discardNotebookEdit}
        />
    );

    // ── View on graph / map (§6.5): makes this the focal person ──────────────
    const announceFocal = (before: string | null, undo: () => void) => {
        if (before === null || before === id) return;
        toast(`${displayName} is now the focal person`, {
            action: { label: 'Undo', onClick: undo },
        });
    };
    const viewOnGraph = () => {
        const { focalPersonId, requestOnGraph } = useFocalStore.getState();
        requestOnGraph(id);
        void navigate({ to: '/' });
        announceFocal(focalPersonId, () => useFocalStore.getState().setFocal(focalPersonId));
    };
    const mapYears = yearsOnMap(person.events ?? []);
    const viewOnMap = (years: { from: number; to: number }) => {
        const { focalPersonId } = useFocalStore.getState();
        const undo = showPersonOnMap(id, years);
        // Not in the address, which the map would read after an Undo while it loads: it writes them there itself
        void navigate({ to: '/map' });
        announceFocal(focalPersonId, undo);
    };

    const gedcomPane = person._gedcom ? (
            <pre className="text-xs font-mono bg-muted/50 p-4 rounded-lg overflow-auto whitespace-pre-wrap">
                {JSON.stringify(person._gedcom, null, 2)}
            </pre>
        ) : (
            <div className="p-8 text-center text-muted-foreground text-sm">No GEDCOM data available</div>
        );

    return (
        <PageShell
            title={displayName}
            back={PEOPLE_BACK}
            primaryAction={canEdit ? { label: 'Add Event', icon: Plus, onClick: openAddEvent } : undefined}
            secondaryActions={[
                { label: 'View on graph', icon: GitBranch, menuOnTablet: true, onClick: viewOnGraph },
                ...(mapYears ? [{ label: 'View on map', icon: Globe, menuOnTablet: true, onClick: () => viewOnMap(mapYears) }] : []),
                ...(canEdit ? [{
                    label: 'Write a story',
                    icon: BookOpen,
                    menuOnTablet: true,
                    onClick: () => void navigate({ to: '/stories/$id', params: { id: 'new' }, search: { person: id } }),
                }] : []),
            ]}
            toolbar={breakpoint === 'tablet' ? (
                <Button
                    ref={contextButtonRef}
                    variant="outline"
                    size="sm"
                    aria-haspopup="dialog"
                    aria-expanded={view.contextOpen}
                    onClick={() => setView(v => ({ ...v, contextOpen: true }))}
                >
                    <PanelRight className="h-4 w-4" /> Context
                </Button>
            ) : undefined}
            bodyClassName="overflow-clip"
            overlays={overlays}
        >
            <PersonPanels
                breakpoint={breakpoint}
                view={view}
                onViewChange={setView}
                contextButtonRef={contextButtonRef}
                identity={identity}
                timeline={<PersonTimeline key={id} timeline={timeline} onEditEvent={canEdit ? openEditEvent : undefined} />}
                assets={assetsPane}
                notebook={notebookPane}
                // Guests get neither GEDCOM data nor history (§6.14)
                gedcom={isGuest ? undefined : gedcomPane}
                // Keyed by person: the page and any open dialog belong to one person, and this page
                // is reused when moving to a relative
                history={isGuest ? undefined : <PersonHistoryTab key={person.id} personId={person.id} onRestore={setRestoring} />}
                lightboxHost={lightboxHost}
                lightboxOpen={!!lightboxAsset}
                dialogOpen={assetPickerOpen || eventDialogOpen || relationshipDialogOpen || showCropDialog
                    || !!deleteConfirmAsset || !!notebookConflict || !!restoring}
            />
        </PageShell>
    );
}

/** The avatar as a button: opens the person's photo, or uploads one where there is none. */
function AvatarButton({ label, onClick, upload, children }: { label: string; onClick?: () => void; upload: boolean; children: ReactNode }) {
    if (!onClick) return <>{children}</>;
    return (
        <button type="button" title={label} aria-label={label} onClick={onClick} className="group relative rounded-full">
            {children}
            {upload && <>
                <span className="reveal-on-hover absolute inset-0 flex items-center justify-center rounded-full bg-black/40 touch:hidden">
                    <Upload className="h-5 w-5 text-white" />
                </span>
                <span className="absolute -right-1 -bottom-1 rounded-full bg-primary p-1.5 text-primary-foreground mouse:hidden">
                    <Upload className="h-3.5 w-3.5" />
                </span>
            </>}
        </button>
    );
}
