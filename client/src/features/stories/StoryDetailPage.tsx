import {
    useState, useEffect, useEffectEvent, useRef, useCallback,
} from 'react';
import { useNavigate, useSearch as useRouterSearch, useBlocker } from '@tanstack/react-router';
import { useStory, useCreateStory, useUpdateStory, useUploadStoryMedia, useDeleteStoryMedia, useDeleteStory, cachedStoryVersion } from '@/shared/api/hooks';
import { usePermissions, useSession } from '@/shared/api/auth';
import { conflictOf, describeConflict, overwriteVersion, type BaseVersion, type ConflictBody } from '@/shared/api/versions';
import { storyMediaToast } from './storyMediaToast';
import { useEditBase } from '@/shared/api/useEditBase';
import { ConflictDialog } from '@/shared/components/ConflictDialog';
import { notifyConflict } from '@/shared/lib/conflictToast';
import { useQueryClient } from '@tanstack/react-query';
import { newCreateKey, storiesApi } from '@/shared/api/stories';
import {
    Dialog, DialogBody, DialogContent, DialogHeader, DialogTitle,
    DialogDescription, DialogFooter,
} from '@/shared/ui/dialog';
import { PersonChip } from '@/shared/components/PersonChip';
import { MilkdownEditor, type MilkdownEditorHandle } from '@/shared/components/MilkdownEditor';
import { SmartDateInput, parseToISO } from '@/shared/components/SmartDateInput';
import { Button } from '@/shared/ui/button';
import { Badge } from '@/shared/ui/badge';
import { Skeleton } from '@/shared/ui/skeleton';
import {
    Pencil, Save, MapPin, CalendarDays,
    X, Lock, Unlock, ChevronLeft, ChevronRight, Star, Trash2,
} from 'lucide-react';
import { toast } from 'sonner';
import { toastFailure } from '@/shared/lib/errorToast';
import { ApiError, mayHaveArrived } from '@/shared/api/errors';
import type { CreateStoryInput, UpdateStoryInput, FullStory } from '@/shared/api/stories';
import type { Place } from '@/shared/api/people';
import { formatPlaceDisplay, formatCoordinates } from '@/shared/lib/places';
import { PlaceSearchCombobox as PlaceSearchComboboxBase } from '@/shared/components/PlaceSearchCombobox';
import { CardMenu } from '@/shared/components/CardActions';
import { PageShell, type PageAction } from '@/shared/components/layout/PageShell';
import { frontmatterOf, isCreatedFrom, isSaveOf, sameText, type FrontmatterState } from './storyText';

/** The date and place as a save sends them: null removes one from the story. A date that can't be
 *  read is left out, so the story keeps it. */
function dateAndPlaceOf(fm: FrontmatterState): Pick<UpdateStoryInput, 'date' | 'place'> {
    return { date: fm.date.trim() ? parseToISO(fm.date) || undefined : null, place: fm.place ?? null };
}

// ── Helpers ─────────────────────────────────────────────────────────────────

/** A base version no story has: a save from it conflicts. */
const UNSEEN_VERSION = 'unseen';

const STORIES_BACK = { label: 'Stories', to: '/stories' } as const;

/** A story as text for the Conflict dialog: title, then body. */
function storyAsText(title: string | undefined, content: string | undefined): string {
    return `${title ?? ''}\n\n${content ?? ''}`.trim();
}


/** Extract person IDs from @N_xxx and [[N_xxx]] patterns in markdown content. */
function extractMentionIds(content: string): string[] {
    const ids = new Set<string>();
    const regex = /(?:@|(?:\[\[))(N_[a-zA-Z0-9_-]+)(?:\]\])?/g;
    let m: RegExpExecArray | null;
    while ((m = regex.exec(content)) !== null) {
        ids.add(m[1]);
    }
    return Array.from(ids);
}

// Story-specific wrapper: adds MapPin icon layout
function PlaceSearchCombobox({ value, onChange, onSelect, initialPlace }: { value: string; onChange: (name: string) => void; onSelect?: (place: Place) => void; initialPlace?: Place | null }) {
    return (
        <div className="flex items-center gap-1.5">
            <MapPin className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
            <PlaceSearchComboboxBase
                value={value}
                onChange={onChange}
                onSelect={onSelect}
                initialPlace={initialPlace}
                debounceMs={200}
                placeholder="Place (city, country…)"
                inputClassName="w-60 border-muted md:h-7 md:w-56"
                dropdownClassName="w-64"
                size="sm"
            />
        </div>
    );
}

// ── Main page ────────────────────────────────────────────────────────────────

export function StoryDetailPage({ id }: { id: string }) {
    const routerSearch = useRouterSearch({ strict: false }) as { mode?: string; person?: string };
    const navigate = useNavigate();

    const isNew = id === 'new';
    const { canEdit, isAdmin } = usePermissions();
    // Viewers only read: a ?mode=edit link opens the story read-only.
    const isEditMode = canEdit && (isNew || routerSearch.mode === 'edit');

    const { data: story, isLoading, error } = useStory(id);
    const createStory = useCreateStory();
    const updateStory = useUpdateStory();
    const deleteStory = useDeleteStory();
    const uploadMedia = useUploadStoryMedia();

    const queryClient = useQueryClient();
    const deleteStoryMedia = useDeleteStoryMedia();
    const me = useSession().data?.username ?? null;

    // When uploading images on a new (unsaved) story, or when auto-saving a new
    // story for the first time, we silently create it to get an ID.
    const silentlyCreatedIdRef = useRef<string | null>(null);

    // Optimistic concurrency (§5.5): the version this edit session started from, following
    // our own writes. Outside edit mode, changes are based on the cached story.
    const editBase = useEditBase('story', () => (isNew ? silentlyCreatedIdRef.current : id));
    const baseFor = (targetId: string) => () => editBase.get() ?? cachedStoryVersion(queryClient, targetId);

    // A save that got 409 CONFLICT: shown in the Conflict dialog. Auto-save pauses until the
    // user overwrites, keeps theirs, or saves again explicitly.
    const [conflict, setConflict] = useState<{ body: ConflictBody<FullStory>; mine: string; navigateAfter: boolean } | null>(null);
    const [autoSavePaused, setAutoSavePaused] = useState(false);
    const [deleteAssetTarget, setDeleteAssetTarget] = useState<string | null>(null);
    const [lightboxAsset, setLightboxAsset] = useState<string | null>(null);

    // Removes the photo from the story; `permanent` (admins) also deletes the file if
    // nothing else uses it.
    const handleDeleteAsset = useCallback(async (permanent: boolean) => {
        if (!deleteAssetTarget) return;
        const filename = deleteAssetTarget;
        const position = queryClient.getQueryData<FullStory>(['story', id])?.metadata.assets.indexOf(filename) ?? -1;
        let removed = false;
        setDeleteAssetTarget(null);
        if (lightboxAsset === filename) setLightboxAsset(null);

        // Optimistically remove the asset from the cached story so the filmstrip
        // updates immediately without waiting for a refetch.
        queryClient.setQueryData(['story', id], (old: FullStory | undefined) => {
            if (!old) return old;
            return { ...old, metadata: { ...old.metadata, assets: (old.metadata.assets ?? []).filter((a: string) => a !== filename) } };
        });

        try {
            const result = await deleteStoryMedia.mutateAsync({ id, filename, permanent });
            removed = true;

            // Strip any inline image references to the deleted asset from the body.
            // Milkdown serializes images as ![caption](/assets/filename).
            const escapedFilename = filename.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
            const imagePattern = new RegExp(`!\\[[^\\]]*\\]\\(/assets/${escapedFilename}\\)\\n?`, 'g');
            // A Discard or Delete that took the text with it leaves nothing to clean or save
            if (!await stoppedRef.current) {
                // `content` trails the editor by Milkdown's onChange debounce
                const text = editorRef.current?.getMarkdown() ?? contentRef2.current;
                const without = text.replace(imagePattern, '');
                if (without !== text) {
                    const cleaned = without.replace(/\n{3,}/g, '\n\n').trim();
                    setContent(cleaned);
                    setIsDirty(true);
                    setEditorResetKey((k) => k + 1);
                    await saveText(id, { content: cleaned }, stopWritesRef.current.signal);
                }
            }
            toast.success(storyMediaToast(permanent, result));
        } catch (error) {
            if (notifyConflict(error, {
                subject: 'This story',
                me,
                onOverwrite: (version) => {
                    updateStory.mutate({ id, data: { content: contentRef2.current }, baseVersion: version });
                },
            })) return;
            // Roll back the optimistic update on failure: at once, as the refetch may have no server
            if (!removed && position >= 0) {
                queryClient.setQueryData(['story', id], (old: FullStory | undefined) => {
                    if (!old || old.metadata.assets.includes(filename)) return old;
                    const assets = [...old.metadata.assets];
                    assets.splice(position, 0, filename);
                    return { ...old, metadata: { ...old.metadata, assets } };
                });
            }
            queryClient.invalidateQueries({ queryKey: ['story', id] });
            toastFailure('Failed to remove photo', error);
        }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- baseFor reads refs and the query cache
    }, [deleteAssetTarget, deleteStoryMedia, updateStory, queryClient, id, lightboxAsset, me]);

    const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
    // Delete and Discard leave the page, but only after a request, which can outlast the
    // confirmation's exit: so its close must not return focus to what opened it (§6.2.2)
    const leavingRef = useRef(false);
    const keepFocusIfLeaving = useCallback((event: Event) => {
        if (!leavingRef.current) return;
        leavingRef.current = false;
        event.preventDefault();
    }, []);

    // Frontmatter state
    const [fm, setFm] = useState<FrontmatterState>({
        title: '',
        date: '',
        place: undefined,
        isPrivate: false,
    });

    // Editor content (raw Markdown)
    // When launched from a person page via ?person=N_xxx, seed the draft with a mention.
    const [content, setContent] = useState(() =>
        isNew && routerSearch.person ? `@${routerSearch.person} ` : ''
    );
    /** The story's text has arrived in `content`: only then is the editor shown. */
    const [contentReady, setContentReady] = useState(isNew);
    // Pre-seeded content (from ?person=) counts as unsaved from the start
    const [isDirty, setIsDirty] = useState(() => !!(isNew && routerSearch.person));
    const [isSaving, setIsSaving] = useState(false);

    const autoSaveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
    const editorRef = useRef<MilkdownEditorHandle>(null);

    // True only when user explicitly clicked Save/Create — prevents cleanup on unmount.
    const userExplicitlySavedRef = useRef(false);
    // Set to true immediately before any intentional navigate() call to suppress the
    // navigation blocker (e.g. after save, or after toolbar-initiated discard).
    const allowNavigationRef = useRef(false);
    // Snapshot of content+fm at the moment edit mode was entered (for Discard).
    const snapRef = useRef<{ content: string; fm: FrontmatterState; version: string | null } | null>(null);
    /** The story as this session last loaded or saved it. A newer copy with the same text differs
     *  only by photos the user added here, also when an upload's answer never came. */
    const ownCopyRef = useRef<FullStory | null>(null);
    /** The user chose to overwrite someone else's text, and no save has done so yet. Not told by the
     *  version: adding or removing a photo moves that on, and the text is still theirs. */
    const overwritePendingRef = useRef(false);
    /** Saves without an answer since the last one that succeeded. One can have reached the server
     *  all the same: the story's text is then the user's own. */
    const unansweredRef = useRef<UpdateStoryInput[]>([]);
    const savedText = (saved: FullStory) => {
        ownCopyRef.current = saved;
        overwritePendingRef.current = false;
        unansweredRef.current = [];
    };
    /** Saves the editor's text. A conflict in which everything a save writes is as this session left
     *  it is only the user's own write, whose answer never came: a photo, or an earlier save. Nobody's
     *  change would be lost, so it is sent again. Not once `signal` says the session was discarded. */
    const saveText = async (targetId: string, data: UpdateStoryInput, signal?: AbortSignal, baseVersion: BaseVersion = baseFor(targetId)) => {
        const send = async (base: BaseVersion) => {
            try {
                savedText(await updateStory.mutateAsync({ id: targetId, data, baseVersion: base }));
            } catch (error) {
                if (mayHaveArrived(error)) unansweredRef.current.push(data);
                throw error;
            }
        };
        try {
            await send(baseVersion);
        } catch (error) {
            const current = conflictOf<FullStory>(error)?.current;
            const ownCopy = ownCopyRef.current;
            if (signal?.aborted || !current || !ownCopy) throw error;
            if (!sameText(current, ownCopy) && !unansweredRef.current.some((sent) => isSaveOf(current, sent, ownCopy))) throw error;
            savedText(current);
            editBase.reset(current._version);
            await send(baseFor(targetId));
        }
    };
    /** What an edit session starts from: the base version of its saves, and what Discard goes back to. */
    const startSessionFrom = (from: FullStory) => {
        editBase.reset(from._version);
        savedText(from);
        snapRef.current = { content: from.content ?? '', fm: frontmatterOf(from), version: from._version ?? null };
    };
    /** Set whenever the editor reports something typed. */
    const typedRef = useRef(false);
    /** Anything typed that the editor, which reports it after a delay, hasn't reported yet? */
    const reportsTyping = () => {
        typedRef.current = false;
        editorRef.current?.flush();
        return typedRef.current;
    };
    /** Photos on their way into the text: unsaved work, though nothing is typed. Each settles once
     *  the photo is in the text (true), or has failed. */
    const uploadsRef = useRef(new Set<Promise<boolean>>());
    /** Counts up to have auto-save try again without anything new typed. */
    const [autoSaveRetry, setAutoSaveRetry] = useState(0);
    /** Aborted for as long as a Discard or Delete runs: it stops the uploads, which other writes to
     *  the story wait for, and nothing typed or added meanwhile is saved, which could bring back
     *  what it takes away. */
    const stopWritesRef = useRef(new AbortController());
    /** While one runs: whether it was done in the end. */
    const stoppedRef = useRef<Promise<boolean> | null>(null);
    /** Photos it stopped or refused: false for each that is not in the text. */
    const stoppedPhotosRef = useRef<Array<Promise<boolean>>>([]);
    /** Runs a Discard or Delete, which says whether it was done, with other writes stopped. When it
     *  wasn't, auto-save saves what was typed meanwhile, and a photo it cost is said to be missing. */
    const withWritesStopped = async (run: () => Promise<boolean>) => {
        if (autoSaveTimer.current) clearTimeout(autoSaveTimer.current);
        stoppedPhotosRef.current = [...uploadsRef.current];
        stopWritesRef.current.abort();
        const running = run().catch((error) => { console.error(error); return false; });
        stoppedRef.current = running;
        const done = await running;
        stoppedRef.current = null;
        stopWritesRef.current = new AbortController();
        setAutoSaveRetry((n) => n + 1);
        if (!done && (await Promise.all(stoppedPhotosRef.current)).includes(false)) {
            toast.error('Photo not added. Please add it again.');
        }
    };

    const handleDelete = async () => {
        leavingRef.current = true;
        setShowDeleteConfirm(false);
        await withWritesStopped(async () => {
            try {
                await deleteStory.mutateAsync(id);
            } catch (error) {
                leavingRef.current = false;
                toastFailure('Failed to delete story', error);
                return false;
            }
            toast.success('Story deleted');
            allowNavigationRef.current = true;
            await navigate({ to: '/stories' });
            // Not before the page is gone, which would ask for it again. Going back must not show it
            queryClient.removeQueries({ queryKey: ['story', id] });
            return true;
        });
    };

    const [uploading, setUploading] = useState(0);
    /** The draft of a new story being created: a photo and a save share one. */
    const creatingRef = useRef<Promise<FullStory> | null>(null);
    const [createKey] = useState(newCreateKey);
    /** Creations that failed without the server refusing them. One can have been done all the same:
     *  creating again then returns that story, whatever it was sent (§5.5). */
    const unansweredCreatesRef = useRef<CreateStoryInput[]>([]);
    /** Whether the server has, or may have, a draft of this new story. */
    const mayHaveDraft = () => !!silentlyCreatedIdRef.current || !!creatingRef.current || unansweredCreatesRef.current.length > 0;
    const createDraft = (input: CreateStoryInput) => {
        creatingRef.current ??= createStory.mutateAsync({ data: input, createKey }).then(({ story: created, madeBefore }) => {
            silentlyCreatedIdRef.current = created.id;
            const unanswered = unansweredCreatesRef.current;
            unansweredCreatesRef.current = [];
            if (!madeBefore || [...unanswered, input].some((sent) => isCreatedFrom(created, sent))) {
                editBase.reset(created._version);
                savedText(created);
            } else {
                // Someone else has changed it since: the next save must conflict
                editBase.reset(UNSEEN_VERSION);
            }
            return created;
        }, (error) => {
            if (mayHaveArrived(error)) unansweredCreatesRef.current.push(input);
            throw error;
        }).finally(() => { creatingRef.current = null; });
        return creatingRef.current;
    };

    // Confirmation dialog for Discard / back-button navigation in edit mode
    const [showDiscardConfirm, setShowDiscardConfirm] = useState(false);
    const askingDiscardRef = useRef(false);
    useEffect(() => { askingDiscardRef.current = showDiscardConfirm; }, [showDiscardConfirm]);
    // Incrementing this key forces the editor to remount after Discard resets content
    const [editorResetKey, setEditorResetKey] = useState(0);

    const showCopy = (copy: FullStory) => {
        const text = copy.content ?? '';
        setFm(frontmatterOf(copy));
        // The editor on screen has the text it was mounted with
        if (contentReady && text !== content && !editorRef.current?.replaceText(text)) setEditorResetKey((k) => k + 1);
        setContent(text);
        setContentReady(true);
        setIsDirty(false);
    };

    // Take a snapshot when first entering edit mode for an existing story.
    // The guard prevents re-snapshotting after auto-save updates the cache.
    useEffect(() => {
        if (!isEditMode || isNew || !story || snapRef.current) return;
        startSessionFrom(story);
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [isEditMode, isNew, story?.id]);

    // Clear snapshot when leaving edit mode (so the next edit session gets a fresh one)
    const leaveSession = useEffectEvent(() => {
        const shown = editBase.get();
        snapRef.current = null;
        editBase.reset(null);
        setAutoSavePaused(false);
        // A copy that came while editing may not have been taken. The next session's base is the
        // cached copy, so that must be the one shown, or its save would overwrite it unseen
        const latest = queryClient.getQueryData<FullStory>(['story', id]);
        if (shown && latest && latest._version !== shown) showCopy(latest);
    });
    useEffect(() => {
        // The save or discard that was let through has left edit mode: the next one asks again
        allowNavigationRef.current = false;
        if (!isEditMode) leaveSession();
    }, [isEditMode]);

    // ── Navigation guard ──────────────────────────────────────────────────────
    // Block all router navigation (sidebar, back, programmatic) when there are
    // unsaved edits. allowNavigationRef bypasses the guard for intentional saves/discards.

    const leavingLosesWork = useCallback(() => {
        if (allowNavigationRef.current) return false;
        return isEditMode && (isDirty || mayHaveDraft() || uploadsRef.current.size > 0 || reportsTyping());
    }, [isEditMode, isDirty]);
    const blocker = useBlocker({
        shouldBlockFn: leavingLosesWork,
        withResolver: true,
        // Reloading and closing the tab: the browser asks, in the same cases
        enableBeforeUnload: leavingLosesWork,
    });

    // Surface the existing discard dialog whenever the blocker intercepts navigation
    useEffect(() => {
        if (blocker.status === 'blocked') setShowDiscardConfirm(true);
    }, [blocker.status]);

    // On unmount: if a draft was auto-created but never explicitly saved, delete it + its assets.
    useEffect(() => {
        return () => {
            if (userExplicitlySavedRef.current || !mayHaveDraft()) return;
            // Fire-and-forget. The server also deletes the draft's uploads that nothing else
            // uses when the user may delete files (admins); for editors they stay as orphans.
            storiesApi.deleteCreated(createKey).catch(() => {});
        };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs only on unmount; the key never changes, and the rest reads refs
    }, []);
    // Latest fm/content for async callbacks that read them after an await.
    const fmRef = useRef(fm);
    const contentRef2 = useRef(content);
    useEffect(() => {
        fmRef.current = fm;
        contentRef2.current = content;
    }, [fm, content]);

    // Sync story data → local state on load
    // While editing, someone else's change is taken whole (text, fields, base version, what Discard
    // goes back to) or, with anything unsaved, not at all. Our own saves leave the text alone.
    // An effect event, so toggling edit mode doesn't itself re-sync.
    const syncFromStory = useEffectEvent((loaded: NonNullable<typeof story>) => {
        const editing = isEditMode && contentReady;
        // Only the user's own photos are new: the next save builds on this copy, and Discard still
        // goes back to where the session started
        if (editing && !isSaving && !conflict && uploadsRef.current.size === 0
            && ownCopyRef.current && sameText(loaded, ownCopyRef.current)) {
            editBase.reset(loaded._version);
        }
        // Unsaved title/date/place edits are the user's text too: never overwrite them
        if (isEditMode && isDirty) return;
        const changedElsewhere = editing && (loaded._version ?? null) !== editBase.get();
        if (changedElsewhere) {
            if (isSaving || conflict || uploadsRef.current.size > 0 || reportsTyping()) return;
            startSessionFrom(loaded);
        }
        // The first copy to arrive always fills the editor, in edit mode too: saving an empty body
        // would empty the story
        if (!editing || changedElsewhere) showCopy(loaded);
        else setFm(frontmatterOf(loaded));
    });
    useEffect(() => {
        // Also once uploads are over, for a copy that came during them
        if (story) syncFromStory(story);
    }, [story, uploading]);

    // Auto-save (3s debounce) while in edit mode — covers both new and existing stories.
    // New stories require a title before the first auto-save creates the draft.
    useEffect(() => {
        if (!isEditMode || !isDirty || autoSavePaused || conflict) return;
        if (isNew && !fm.title.trim()) return;
        if (autoSaveTimer.current) clearTimeout(autoSaveTimer.current);
        autoSaveTimer.current = setTimeout(async () => {
            await doSave(false);
        }, 3000);
        return () => { if (autoSaveTimer.current) clearTimeout(autoSaveTimer.current); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [content, fm, isDirty, autoSavePaused, conflict, autoSaveRetry]);

    // What could not be saved while offline is saved once the connection is back
    useEffect(() => {
        const retry = () => setAutoSaveRetry((n) => n + 1);
        window.addEventListener('online', retry);
        return () => window.removeEventListener('online', retry);
    }, []);

    const doSave = async (navigateAfter = true): Promise<void> => {
        // Not the state: a save that follows another runs before the next render's
        const fm = fmRef.current;
        const { signal } = stopWritesRef.current;
        if (signal.aborted) return;
        if (!fm.title.trim()) { toast.error('Title is required'); return; }
        if (fm.date && !parseToISO(fm.date)) {
            toast.error('Invalid date — try "15 Jun 1944" or "1944-06-15"');
            return;
        }
        setIsSaving(true);
        try {
            // Save and Create leave the editor, so photos must be in the text first
            while (navigateAfter && uploadsRef.current.size > 0) {
                // With one missing, save the text but stay, so it can be added again
                if ((await Promise.all(uploadsRef.current)).includes(false)) navigateAfter = false;
            }
            await creatingRef.current?.catch(() => {});
            if (signal.aborted) return;
            // `content` trails the editor by Milkdown's onChange debounce
            const latestContent = editorRef.current?.getMarkdown() ?? contentRef2.current;
            setContent(latestContent);
            const mentionedPeople = extractMentionIds(latestContent);
            const sentFm = fm;
            // Edits typed while the save was in flight stay dirty, so auto-save runs again
            // and leaving the page still warns. Before Save or Create leaves, they are saved too.
            const markSaved = () => {
                const nowContent = editorRef.current?.getMarkdown() ?? contentRef2.current;
                const allSaved = nowContent === latestContent && JSON.stringify(fmRef.current) === JSON.stringify(sentFm);
                if (allSaved) setIsDirty(false);
                return allSaved;
            };
            // Not under an open "Discard changes?": the answer decides
            const leaves = () => navigateAfter && !askingDiscardRef.current;
            const payload: UpdateStoryInput = {
                title: fm.title,
                content: latestContent,
                ...dateAndPlaceOf(fm),
                people: mentionedPeople,
                private: fm.isPrivate,
            };
            if (isNew) {
                let createdId = silentlyCreatedIdRef.current;
                let saved = false;
                if (!createdId) {
                    const input: CreateStoryInput = {
                        ...payload, title: fm.title, date: payload.date ?? undefined, place: payload.place ?? undefined,
                    };
                    const created = await createDraft(input);
                    if (signal.aborted) return;
                    createdId = created.id;
                    // An earlier try, or a photo's, can have made it, with what was sent then
                    saved = isCreatedFrom(created, input);
                }
                if (!saved) {
                    try {
                        await saveText(createdId, payload, signal);
                    } catch (error) {
                        if (signal.aborted || !(error instanceof ApiError && error.status === 404)) throw error;
                        // The draft is gone, such as by a Discard whose answer was lost: make it again
                        silentlyCreatedIdRef.current = null;
                        return await doSave(navigateAfter);
                    }
                }
                if (signal.aborted) return;
                if (!markSaved() && navigateAfter) return await doSave();
                if (leaves()) {
                    toast.success('Story created');
                    userExplicitlySavedRef.current = true;
                    allowNavigationRef.current = true;
                    navigate({ to: '/stories/$id', params: { id: createdId } });
                }
            } else {
                await saveText(id, payload, signal);
                // Discarded meanwhile: what was typed since must not be saved after the revert
                if (signal.aborted) return;
                if (!markSaved() && navigateAfter) return await doSave();
                if (leaves()) {
                    userExplicitlySavedRef.current = true;
                    allowNavigationRef.current = true;
                    navigate({ to: '/stories/$id', params: { id }, search: {} });
                }
            }
            setAutoSavePaused(false);
        } catch (error) {
            // Discarded meanwhile: Discard goes by what the server has
            if (signal.aborted) return;
            const body = conflictOf<FullStory>(error);
            if (body) {
                // Someone else saved first: keep the user's text and let them choose
                setAutoSavePaused(true);
                const latest = editorRef.current?.getMarkdown() ?? content;
                setConflict({ body, mine: storyAsText(fm.title, latest), navigateAfter });
            } else {
                toastFailure('Failed to save story', error);
            }
        } finally {
            setIsSaving(false);
        }
    };

    // ── Conflict resolution (§5.5) ────────────────────────────────────────────

    const handleConflictOverwrite = async () => {
        if (!conflict) return;
        const theirs = overwriteVersion(conflict.body);
        editBase.reset(theirs);
        overwritePendingRef.current = true;
        const navigateAfter = conflict.navigateAfter;
        setConflict(null);
        await doSave(navigateAfter);
    };

    const handleConflictKeepTheirs = () => {
        const current = conflict?.body.current;
        setConflict(null);
        setAutoSavePaused(false);
        if (!current) return;
        const targetId = isNew ? silentlyCreatedIdRef.current ?? id : id;
        queryClient.setQueryData(['story', targetId], current);
        startSessionFrom(current);
        setContent(current.content ?? '');
        setFm(frontmatterOf(current));
        setIsDirty(false);
        setEditorResetKey((k) => k + 1);
    };

    // ── Discard ───────────────────────────────────────────────────────────────

    // However the dialog is closed, a blocked navigation is called off, so the next one asks again
    const keepEditing = () => {
        if (blocker.status === 'blocked') blocker.reset?.();
        setShowDiscardConfirm(false);
    };

    const handleDiscard = async () => {
        leavingRef.current = true;
        setShowDiscardConfirm(false);
        await withWritesStopped(discardChanges);
    };

    /** False when it could not be done, and the editor stays as it is. */
    const discardChanges = async (): Promise<boolean> => {
        // Was navigation blocked by the router, or was this triggered by the toolbar?
        // In the blocker case we call proceed() and the router takes the user to their
        // intended destination. In the toolbar case we navigate explicitly.
        const viaBlocker = blocker.status === 'blocked';

        if (isNew) {
            // Delete the draft, also one still being created, then allow navigation
            await creatingRef.current?.catch(() => {});
            if (mayHaveDraft()) {
                setIsSaving(true);
                try {
                    // Deleting the story also deletes its unused uploads for admins (see unmount)
                    await storiesApi.deleteCreated(createKey);
                } catch (error) {
                    // The draft is, or may be, still there: stay, so it can be tried again
                    leavingRef.current = false;
                    if (viaBlocker) blocker.reset?.();
                    toastFailure('Failed to discard changes', error);
                    if (mayHaveArrived(error)) setIsDirty(true);
                    return false;
                } finally {
                    setIsSaving(false);
                }
                silentlyCreatedIdRef.current = null;
                unansweredCreatesRef.current = [];
            }
            if (viaBlocker) {
                blocker.proceed?.();
            } else {
                allowNavigationRef.current = true;
                navigate({ to: '/stories' });
            }
        } else {
            // Revert server to the snapshot captured when entering edit mode
            const snap = snapRef.current;
            if (snap) {
                // On a conflict the server keeps the other person's version: show that, not the snapshot
                let shown: { content: string; fm: FrontmatterState } = { content: snap.content, fm: snap.fm };
                const revert: UpdateStoryInput = {
                    title: snap.fm.title,
                    content: snap.content,
                    // As it was written, also a date the app can't read
                    date: snap.fm.date || null,
                    place: snap.fm.place ?? null,
                    people: extractMentionIds(snap.content),
                    private: snap.fm.isPrivate,
                };
                setIsSaving(true);
                try {
                    await saveText(id, revert, undefined, () => {
                        const base = baseFor(id)();
                        // An Overwrite that failed: their version is not this session's to revert
                        return overwritePendingRef.current ? ownCopyRef.current?._version ?? base : base;
                    });
                } catch (error) {
                    const body = conflictOf<FullStory>(error);
                    if (body) {
                        // Reverting now would overwrite the other person's change
                        toast.warning(`Not reverted: ${describeConflict(body, { me })}. The story keeps their version.`);
                        const current = body.current;
                        if (current) {
                            shown = {
                                content: current.content ?? '',
                                fm: frontmatterOf(current),
                            };
                        } else {
                            void queryClient.invalidateQueries({ queryKey: ['story', id] });
                        }
                    } else if (error instanceof ApiError && error.status === 404) {
                        // Deleted elsewhere: nothing to revert, and nothing to go back to
                        toast.warning('This story has been deleted. Your changes were not saved.');
                        void queryClient.invalidateQueries({ queryKey: ['stories'] });
                        if (viaBlocker) {
                            blocker.proceed?.();
                        } else {
                            allowNavigationRef.current = true;
                            navigate({ to: '/stories' });
                        }
                        return true;
                    } else if (editBase.get() !== snap.version || unansweredRef.current.some((sent) => sent !== revert)) {
                        // The server has auto-saved edits, or may have, and still does: keep showing them
                        leavingRef.current = false;
                        if (viaBlocker) blocker.reset?.();
                        toastFailure('Failed to discard changes', error);
                        // Done all the same, it took away what the editor shows: save that again
                        if (mayHaveArrived(error)) setIsDirty(true);
                        return false;
                    }
                    // Otherwise nothing was saved since editing started: there is nothing to revert
                } finally {
                    setIsSaving(false);
                }
                setContent(shown.content);
                setFm(shown.fm);
            }
            setIsDirty(false);
            setEditorResetKey((k) => k + 1);
            snapRef.current = null;
            if (viaBlocker) {
                blocker.proceed?.();
            } else {
                allowNavigationRef.current = true;
                navigate({ to: '/stories/$id', params: { id }, search: {} });
            }
        }
        return true;
    };

    // ── Image upload handler ──────────────────────────────────────────────────

    const uploadImage = async (file: File, signal: AbortSignal): Promise<string> => {
        let targetId: string;

        if (isNew) {
            // Re-use a silently-created story if one already exists from a prior upload
            if (silentlyCreatedIdRef.current) {
                targetId = silentlyCreatedIdRef.current;
            } else {
                const currentFm = fmRef.current;
                // Auto-create the story so we have an ID to attach media to
                const isoDate = parseToISO(currentFm.date) || undefined;
                const created = await createDraft({
                    title: currentFm.title,
                    content: contentRef2.current,
                    date: isoDate,
                    place: currentFm.place || undefined,
                    people: extractMentionIds(contentRef2.current),
                    private: currentFm.isPrivate,
                });
                signal.throwIfAborted();
                targetId = created.id;
                toast.info('Uploading image — click Create to keep this story');
            }
        } else {
            targetId = id;
        }

        const updated = await uploadMedia.mutateAsync({ id: targetId, file, signal });
        return updated.metadata.assets[updated.metadata.assets.length - 1];
    };

    const handleImageUpload = (file: File): Promise<string> => {
        // A new story is created to attach the photo to, and that needs a title
        if (isNew && !silentlyCreatedIdRef.current && !creatingRef.current && !fmRef.current.title.trim()) {
            toast.error('Add a title before uploading images');
            return Promise.reject(new Error('No title'));
        }
        const { signal } = stopWritesRef.current;
        if (signal.aborted) {
            stoppedPhotosRef.current.push(Promise.resolve(false));
            return Promise.reject(new DOMException('Being discarded or deleted', 'AbortError'));
        }
        const upload = uploadImage(file, signal);
        // Over once the editor, which waits for the name, has put the photo in: a moment later
        const over = upload.then(() => true, (error) => {
            if (!signal.aborted) toastFailure('Failed to upload photo', error);
            return false;
        }).then((done) => new Promise<boolean>((resolve) => { setTimeout(() => resolve(done)); }));
        uploadsRef.current.add(over);
        setUploading((n) => n + 1);
        void over.then(() => {
            uploadsRef.current.delete(over);
            setUploading((n) => n - 1);
        });
        return upload;
    };

    // ── Lightbox for filmstrip ────────────────────────────────────────────────

    useEffect(() => {
        if (!lightboxAsset) return;
        const currentAssets = story?.metadata.assets ?? [];
        const handler = (e: KeyboardEvent) => {
            if (e.key === 'Escape') { setLightboxAsset(null); return; }
            if (currentAssets.length <= 1) return;
            const idx = currentAssets.indexOf(lightboxAsset);
            if (e.key === 'ArrowLeft') setLightboxAsset(currentAssets[(idx - 1 + currentAssets.length) % currentAssets.length]);
            if (e.key === 'ArrowRight') setLightboxAsset(currentAssets[(idx + 1) % currentAssets.length]);
        };
        document.addEventListener('keydown', handler);
        return () => document.removeEventListener('keydown', handler);
    }, [lightboxAsset, story?.metadata.assets]);

    // Set an asset as cover (first in the assets array)
    const handleSetCover = useCallback(async (filename: string) => {
        const currentAssets = story?.metadata.assets ?? [];
        if (currentAssets[0] === filename) return;
        const reordered = [filename, ...currentAssets.filter((a) => a !== filename)];
        try {
            const targetId = isNew ? (silentlyCreatedIdRef.current ?? id) : id;
            try {
                await updateStory.mutateAsync({ id: targetId, data: { assets: reordered }, baseVersion: baseFor(targetId) });
            } catch (error) {
                if (notifyConflict(error, {
                    subject: 'This story',
                    me,
                    onOverwrite: (version) => {
                        updateStory.mutate({ id: targetId, data: { assets: reordered }, baseVersion: version });
                    },
                })) return;
                throw error;
            }
            toast.success('Cover image updated');
        } catch (error) {
            toastFailure('Failed to update cover image', error);
        }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- baseFor reads refs and the query cache
    }, [story?.metadata.assets, updateStory, id, isNew, me]);

    // ── Mention click handler ─────────────────────────────────────────────────

    const handleMentionClick = useCallback((personId: string) => {
        navigate({ to: '/people/$id', params: { id: personId } });
    }, [navigate]);

    // ── Loading / error ───────────────────────────────────────────────────────

    if (!isNew && isLoading) {
        return (
            <PageShell title="Story" back={STORIES_BACK} maxWidth="reading">
                <div className="p-8 space-y-4">
                    <Skeleton className="h-8 w-64" />
                    <Skeleton className="h-4 w-32" />
                    <Skeleton className="h-64 w-full" />
                </div>
            </PageShell>
        );
    }

    // Viewers cannot create stories: /stories/new has nothing to show them.
    // A refresh that fails leaves the story shown, unless it is gone (its text stays while editing).
    const gone = error instanceof ApiError && error.status === 404 && !isEditMode;
    if ((isNew && !canEdit) || (!isNew && (gone || !story))) {
        return (
            <PageShell title="Story not found" back={STORIES_BACK} maxWidth="reading">
                <div className="p-8 text-center text-muted-foreground">
                    Story not found.{' '}
                    <Button variant="link" onClick={() => navigate({ to: '/stories' })}>
                        Back to Stories
                    </Button>
                </div>
            </PageShell>
        );
    }

    const assets = story?.metadata.assets ?? [];
    const mentionedPeople = Array.from(new Set([
        ...(story?.metadata.people ?? []),
        ...(story?.mentions ?? []),
    ]));

    // ── Top bar: back link, title, actions (PageShell) ───────────────────────

    const title = fm.title || (isNew ? 'New Story' : story?.metadata.title) || 'Story';
    const deleteAction: PageAction | undefined = !isNew && canEdit
        ? { label: 'Delete', icon: Trash2, destructive: true, onClick: () => setShowDeleteConfirm(true) }
        : undefined;
    const primaryAction: PageAction | undefined = isEditMode
        ? {
            label: isNew ? 'Create' : 'Save',
            icon: Save,
            onClick: () => doSave(true),
            disabled: isSaving || (isNew && !fm.title.trim()),
            footer: true,
        }
        : canEdit
            ? { label: 'Edit Story', icon: Pencil, onClick: () => navigate({ to: '/stories/$id', params: { id }, search: { mode: 'edit' } }) }
            : undefined;
    // A save that waits for an upload can take long, and Discard stops the upload
    const canDiscard = !isSaving || uploading > 0;
    const secondaryActions: PageAction[] = [
        ...(isEditMode ? [{ label: 'Discard', icon: X, onClick: () => setShowDiscardConfirm(true), disabled: !canDiscard, footer: true }] : []),
        ...(deleteAction ? [deleteAction] : []),
    ];
    const saveStatus = isEditMode ? (
        <span className="text-xs text-muted-foreground italic">
            {isSaving ? 'Saving…' : isDirty || uploading > 0 ? 'Unsaved' : 'Saved'}
        </span>
    ) : undefined;

    // ── Filmstrip ─────────────────────────────────────────────────────────────

    const filmstrip = assets.length > 0 ? (
        <div className="mt-8">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground mb-3">
                Photos & Attachments
            </h3>
            {/* Scrolls sideways inside itself (SPECIFICATION.md §6.2.2) */}
            <div data-scroll-x className="flex gap-2 overflow-x-auto pb-2">
                {assets.map((asset, i) => {
                    const isCover = i === 0;
                    return (
                        <div key={asset} className="shrink-0">
                            <div className="group relative">
                            <button
                                onClick={() => setLightboxAsset(asset)}
                                className={`w-24 h-24 rounded-md overflow-hidden border transition-colors ${
                                    isCover ? 'border-primary/60' : 'border-border hover:border-primary/50'
                                }`}
                            >
                                <img
                                    src={`/assets/${asset}`}
                                    alt={asset}
                                    className="w-full h-full object-cover"
                                    loading="lazy"
                                />
                            </button>
                            {/* Cover badge */}
                            {isCover && (
                                <span className="absolute top-1 left-1 flex items-center gap-0.5 bg-primary/80 text-primary-foreground text-[9px] font-semibold px-1 py-0.5 rounded leading-none pointer-events-none">
                                    <Star className="h-2 w-2 fill-current" /> Cover
                                </span>
                            )}
                            {/* Edit mode overlays */}
                            {isEditMode && (
                                <div className="absolute inset-0 reveal-on-hover touch:hidden rounded-md overflow-hidden">
                                    {/* Dim */}
                                    <div className="absolute inset-0 bg-black/40" />
                                    {/* Delete — top-right */}
                                    <button
                                        onClick={(e) => { e.stopPropagation(); setDeleteAssetTarget(asset); }}
                                        className="absolute top-1 right-1 p-0.5 rounded bg-black/50 hover:bg-destructive text-white"
                                        aria-label="Remove photo"
                                    >
                                        <Trash2 className="h-3 w-3" />
                                    </button>
                                    {/* Set cover — bottom, non-cover only */}
                                    {!isCover && (
                                        <button
                                            onClick={(e) => { e.stopPropagation(); handleSetCover(asset); }}
                                            className="absolute bottom-0 inset-x-0 flex items-center justify-center pb-1.5 text-white text-[9px] font-semibold gap-0.5"
                                        >
                                            <Star className="h-2.5 w-2.5" /> Set cover
                                        </button>
                                    )}
                                </div>
                            )}
                            </div>
                            {isEditMode && <CardMenu
                                subject={`photo ${i + 1}`}
                                className="w-full"
                                actions={[
                                    ...(isCover ? [] : [{ label: 'Set cover', icon: Star, onClick: () => handleSetCover(asset) }]),
                                    { label: 'Remove photo', icon: Trash2, destructive: true, onClick: () => setDeleteAssetTarget(asset) },
                                ]}
                            />}
                        </div>
                    );
                })}
            </div>
        </div>
    ) : null;

    // ── Unified render (view + edit) ──────────────────────────────────────────

    const overlays = (
        <>
            {/* Asset delete confirmation */}
            <Dialog open={!!deleteAssetTarget} onOpenChange={(open) => !open && setDeleteAssetTarget(null)}>
                <DialogContent size="fit">
                    <DialogHeader>
                        <DialogTitle>Remove photo?</DialogTitle>
                        <DialogDescription>
                            The photo will be removed from this story.
                        </DialogDescription>
                    </DialogHeader>
                    <DialogBody className="space-y-2 text-sm text-muted-foreground">
                        <p><strong className="text-foreground">Remove from story</strong> — the file stays in the asset gallery.</p>
                        {isAdmin && <p><strong className="text-foreground">Delete file</strong> — also deletes the file from disk, unless a person, event or other story still uses it. This cannot be undone.</p>}
                    </DialogBody>
                    <DialogFooter>
                        <Button variant="outline" onClick={() => setDeleteAssetTarget(null)}>Cancel</Button>
                        <Button variant={isAdmin ? 'outline' : 'destructive'} onClick={() => handleDeleteAsset(false)} disabled={deleteStoryMedia.isPending}>
                            Remove from story
                        </Button>
                        {isAdmin && (
                            <Button variant="destructive" onClick={() => handleDeleteAsset(true)} disabled={deleteStoryMedia.isPending}>
                                {deleteStoryMedia.isPending ? 'Deleting…' : 'Delete file'}
                            </Button>
                        )}
                    </DialogFooter>
                </DialogContent>
            </Dialog>

            {/* Delete confirmation */}
            <Dialog open={showDeleteConfirm} onOpenChange={setShowDeleteConfirm}>
                <DialogContent size="fit" onCloseAutoFocus={keepFocusIfLeaving}>
                    <DialogHeader>
                        <DialogTitle>Delete story?</DialogTitle>
                        <DialogDescription>
                            "{fm.title || story?.metadata.title}" will be permanently deleted. This cannot be undone.
                        </DialogDescription>
                    </DialogHeader>
                    <DialogFooter>
                        <Button variant="outline" onClick={() => setShowDeleteConfirm(false)}>
                            Cancel
                        </Button>
                        <Button variant="destructive" onClick={handleDelete} disabled={deleteStory.isPending}>
                            {deleteStory.isPending ? 'Deleting…' : 'Delete'}
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>

            {/* Save conflict (§5.5) */}
            <ConflictDialog
                open={!!conflict}
                subject="this story"
                changedBy={conflict ? describeConflict(conflict.body, { me }) : ''}
                theirs={storyAsText(conflict?.body.current?.metadata.title, conflict?.body.current?.content)}
                mine={conflict?.mine ?? ''}
                busy={isSaving}
                onOverwrite={handleConflictOverwrite}
                onKeepTheirs={handleConflictKeepTheirs}
                onClose={() => setConflict(null)}
            />

            {/* Discard confirmation */}
            <Dialog open={showDiscardConfirm} onOpenChange={(open) => { if (!open) keepEditing(); }}>
                <DialogContent size="fit" onCloseAutoFocus={keepFocusIfLeaving}>
                    <DialogHeader>
                        <DialogTitle>Discard changes?</DialogTitle>
                        <DialogDescription>
                            {isNew
                                // Only an admin's draft deletion also deletes its unused uploads (§7.3)
                                ? isAdmin
                                    ? 'This story will not be saved and any uploaded images will be deleted.'
                                    : 'This story will not be saved. Any uploaded images stay in the asset gallery.'
                                : 'Your unsaved changes will be reverted to the last saved version.'}
                        </DialogDescription>
                    </DialogHeader>
                    <DialogFooter>
                        <Button variant="ghost" onClick={keepEditing}>
                            Keep editing
                        </Button>
                        <Button variant="destructive" onClick={handleDiscard} disabled={!canDiscard}>
                            Discard
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>

            {/* Lightbox */}
            {lightboxAsset && (() => {
                const lbAssets = story?.metadata.assets ?? [];
                const lbIdx = lbAssets.indexOf(lightboxAsset);
                const isCover = lbIdx === 0;
                return (
                    <div
                        className="fixed inset-0 bg-black/85 z-50 flex items-center justify-center"
                        onClick={() => setLightboxAsset(null)}
                    >
                        <button
                            type="button"
                            onClick={() => setLightboxAsset(null)}
                            className="absolute top-4 right-4 p-2 rounded-full bg-white/10 hover:bg-white/20 text-white"
                        >
                            <X className="h-5 w-5" />
                        </button>

                        {/* Prev */}
                        {lbAssets.length > 1 && (
                            <button
                                type="button"
                                className="absolute left-4 p-2 rounded-full bg-white/10 hover:bg-white/20 text-white"
                                onClick={(e) => {
                                    e.stopPropagation();
                                    setLightboxAsset(lbAssets[(lbIdx - 1 + lbAssets.length) % lbAssets.length]);
                                }}
                            >
                                <ChevronLeft className="h-6 w-6" />
                            </button>
                        )}

                        <div className="flex flex-col items-center gap-3" onClick={(e) => e.stopPropagation()}>
                            <img
                                src={`/assets/${lightboxAsset}`}
                                alt={lightboxAsset}
                                className="max-w-[90vw] max-h-[80vh] object-contain rounded-lg shadow-2xl"
                            />
                            {/* Footer: counter + set cover */}
                            <div className="flex items-center gap-4">
                                {lbAssets.length > 1 && (
                                    <span className="text-white/60 text-sm tabular-nums">
                                        {lbIdx + 1} / {lbAssets.length}
                                    </span>
                                )}
                                {isEditMode && !isCover && (
                                    <button
                                        type="button"
                                        onClick={() => handleSetCover(lightboxAsset)}
                                        className="flex items-center gap-1.5 text-sm text-white/80 hover:text-white bg-white/10 hover:bg-white/20 px-3 py-1.5 rounded-full transition-colors"
                                    >
                                        <Star className="h-3.5 w-3.5" />
                                        Set as cover
                                    </button>
                                )}
                                {isCover && (
                                    <span className="flex items-center gap-1.5 text-sm text-primary-foreground/80 bg-primary/60 px-3 py-1.5 rounded-full">
                                        <Star className="h-3.5 w-3.5 fill-current" />
                                        Cover image
                                    </span>
                                )}
                            </div>
                        </div>

                        {/* Next */}
                        {lbAssets.length > 1 && (
                            <button
                                type="button"
                                className="absolute right-4 p-2 rounded-full bg-white/10 hover:bg-white/20 text-white"
                                onClick={(e) => {
                                    e.stopPropagation();
                                    setLightboxAsset(lbAssets[(lbIdx + 1) % lbAssets.length]);
                                }}
                            >
                                <ChevronRight className="h-6 w-6" />
                            </button>
                        )}
                    </div>
                );
            })()}
        </>
    );

    return (
        <PageShell
            title={title}
            back={STORIES_BACK}
            primaryAction={primaryAction}
            secondaryActions={secondaryActions}
            toolbar={saveStatus}
            maxWidth="reading"
            overlays={overlays}
        >
            <div className="px-6 py-8">
                    {/* Title — same visual styles in both modes */}
                    {isEditMode ? (
                        <input
                            type="text"
                            placeholder="Story title…"
                            value={fm.title}
                            onChange={(e) => { setFm((p) => ({ ...p, title: e.target.value })); setIsDirty(true); }}
                            className="w-full mb-3 bg-transparent border-none outline-none text-3xl font-bold text-foreground placeholder:text-muted-foreground/50"
                            style={{ fontFamily: '"Merriweather Variable", Georgia, serif', lineHeight: '1.3', fontSize: '1.875rem' }}
                        />
                    ) : (
                        // The article's heading; the page's h1 is the title in the top bar
                        <h2
                            className="font-serif text-3xl font-bold mb-3"
                            style={{ fontFamily: '"Merriweather Variable", Georgia, serif', lineHeight: '1.3' }}
                        >
                            {fm.title || story?.metadata.title}
                        </h2>
                    )}

                    {/* Meta row */}
                    <div className="flex flex-wrap items-start gap-x-4 gap-y-2 mb-4">
                        {isEditMode ? (
                            <>
                                {/* Date */}
                                <div className="flex items-center gap-1.5">
                                    <CalendarDays className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
                                    <SmartDateInput
                                        value={fm.date}
                                        onChange={(display) => { setFm((p) => ({ ...p, date: display })); setIsDirty(true); }}
                                        placeholder="Date (e.g. 15 Jun 1944)"
                                        className="w-60 border-muted md:h-7 md:w-52"
                                    />
                                </div>

                                {/* Place */}
                                <PlaceSearchCombobox
                                    value={formatPlaceDisplay(fm.place)}
                                    onChange={(text) => { setFm((p) => ({ ...p, place: text ? { name: text } : undefined })); setIsDirty(true); }}
                                    onSelect={(place) => { setFm((p) => ({ ...p, place })); setIsDirty(true); }}
                                    initialPlace={fm.place}
                                />

                                {/* Private toggle */}
                                <button
                                    onClick={() => { setFm((p) => ({ ...p, isPrivate: !p.isPrivate })); setIsDirty(true); }}
                                    className={`flex items-center gap-1 text-xs px-2 py-1 rounded-md transition-colors ${
                                        fm.isPrivate
                                            ? 'bg-amber-100 text-amber-700 dark:bg-amber-900/30 dark:text-amber-400'
                                            : 'text-muted-foreground hover:bg-muted'
                                    }`}
                                >
                                    {fm.isPrivate ? <Lock className="h-3 w-3" /> : <Unlock className="h-3 w-3" />}
                                    {fm.isPrivate ? 'Private' : 'Public'}
                                </button>
                            </>
                        ) : (
                            <>
                                {!!fm.date && (
                                    <span
                                        className="h-7 flex items-center gap-1 text-sm text-muted-foreground"
                                        title="When this story occurred"
                                    >
                                        <CalendarDays className="h-3.5 w-3.5 shrink-0" />
                                        {fm.date}
                                    </span>
                                )}
                                {!!fm.place && (
                                    <span className="flex items-center gap-1 text-sm text-muted-foreground">
                                        <MapPin className="h-3.5 w-3.5 shrink-0" />
                                        <span>
                                            {formatPlaceDisplay(fm.place)}
                                            {!!formatCoordinates(fm.place) && (
                                                <span className="ml-1.5 text-xs text-green-600 dark:text-green-400">{formatCoordinates(fm.place)}</span>
                                            )}
                                        </span>
                                    </span>
                                )}
                                {!!fm.isPrivate && (
                                    <span className="h-7 flex items-center">
                                        <Badge variant="secondary" className="text-xs">
                                            <Lock className="h-3 w-3 mr-1" />
                                            Private
                                        </Badge>
                                    </span>
                                )}
                            </>
                        )}
                    </div>

                    {/* People chips — always shown */}
                    {mentionedPeople.length > 0 && (
                        <div className="flex flex-wrap items-center gap-1.5 mb-3">
                            {mentionedPeople.map((pid) => (
                                <PersonChip key={pid} id={pid} />
                            ))}
                        </div>
                    )}

                    {/* Body — bordered section marks where prose begins and ends */}
                    <div className="border-t border-b border-border py-6">
                        {contentReady && (isEditMode || content) && (
                            <MilkdownEditor
                                ref={editorRef}
                                key={`editor-${editorResetKey}`}
                                content={content}
                                onChange={(md) => { typedRef.current = true; setContent(md); setIsDirty(true); }}
                                onImageUpload={handleImageUpload}
                                enableMentions={true}
                                readOnly={!isEditMode}
                                onMentionClick={!isEditMode ? handleMentionClick : undefined}
                            />
                        )}

                        {/* Tip — below editor, inside content boundary */}
                        {isEditMode && (
                            <p className="text-[10px] text-muted-foreground/50 mt-3">
                                Tip: type <kbd className="font-mono bg-muted px-0.5 rounded">@</kbd> to mention a person, <kbd className="font-mono bg-muted px-0.5 rounded">/</kbd> for block commands, or write raw Markdown.
                            </p>
                        )}
                    </div>

                    {filmstrip}

                    {!isEditMode && story?.metadata.modified_at && (
                        <p className="text-[10px] text-muted-foreground/50 mt-4 text-right">
                            Last edited {new Date(story.metadata.modified_at).toLocaleDateString()}
                        </p>
                    )}
            </div>
        </PageShell>
    );
}
