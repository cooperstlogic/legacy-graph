import { create } from 'zustand';
import { followWrites } from '@/shared/api/versions';

// Notebook texts that are not in the person's own data: being saved, or left by a save that
// failed (SPECIFICATION.md §6.5.4). They are kept outside the person page, because a save can
// outlive its editor: the user may have moved on. Nothing here survives a reload or a sign-out.
//
// A failed save's text is kept until a later save of that notebook succeeds (every edit starts
// from the kept text, so that save has it), the user discards it, or a newer one fails.

interface NotebookText {
    text: string;
    /** Version it was written from (§5.5), following this tab's writes to the person. */
    base: { get: () => string | null; stop: () => void };
    /** Later saves have higher numbers. */
    order: number;
}

interface NotebookSaves {
    saving: Record<string, NotebookText | undefined>;
    unsaved: Record<string, NotebookText | undefined>;
}

export const useNotebookSaves = create<NotebookSaves>(() => ({ saving: {}, unsaved: {} }));

const set = (kind: keyof NotebookSaves, key: string, value: NotebookText | undefined) =>
    useNotebookSaves.setState(s => ({ [kind]: { ...s[kind], [key]: value } }));

let lastOrder = 0;
/** The latest successful save's order, by notebook: an earlier save's failure can be reported
 *  after it. */
const lastSucceeded = new Map<string, number>();
/** Texts of the saves that failed since the last one that didn't, by notebook. One can have
 *  reached the server all the same, with only its answer lost. */
const failedTexts = new Map<string, string[]>();
/** Grows at every reset, so saves from before it leave nothing behind. */
let resets = 0;

/** Kept per user: when a session ends, someone else may sign in without a reload. */
export const notebookKey = (username: string | null, personId: string) => `${username ?? ''}:${personId}`;

export const savingNotebookText = (key: string) => useNotebookSaves.getState().saving[key]?.text;
export const unsavedNotebook = (key: string) => useNotebookSaves.getState().unsaved[key];

/** What a new edit starts from, if not the person's own data: its text and its base go
 *  together. The running save is always newer than a kept text. */
export const pendingNotebook = (key: string) => useNotebookSaves.getState().saving[key] ?? unsavedNotebook(key);

/** Drop the kept text: `only` that one if given, for an edit that must not drop a newer one. */
export function discardUnsavedNotebook(key: string, only?: NotebookText): void {
    const kept = unsavedNotebook(key);
    if (!kept || (only && kept !== only)) return;
    kept.base.stop();
    set('unsaved', key, undefined);
}

/** A save starts. Call `succeeded` or `failed` when it ends; `failed` returns the kept text,
 *  or nothing if a later save has made it obsolete. */
export function beginNotebookSave(key: string, personId: string, text: string, base: string | null) {
    const entry: NotebookText = { text, base: followWrites('person', personId, base), order: ++lastOrder };
    const startedIn = resets;
    set('saving', key, entry);
    const end = () => { if (useNotebookSaves.getState().saving[key] === entry) set('saving', key, undefined); };
    return {
        baseVersion: () => entry.base.get(),
        /** After a conflict with `current`: if that is what an earlier failed save sent, it is this
         *  user's own text and nobody's change. True then, with `version` as the save's new base. */
        continueFrom: (current: string, version: string): boolean => {
            if (startedIn !== resets || !failedTexts.get(key)?.some(sent => sent.trim() === current.trim())) return false;
            entry.base.stop();
            entry.base = followWrites('person', personId, version);
            return true;
        },
        succeeded: () => {
            end();
            failedTexts.delete(key);
            entry.base.stop();
            lastSucceeded.set(key, Math.max(entry.order, lastSucceeded.get(key) ?? 0));
            const kept = unsavedNotebook(key);
            if (kept && kept.order < entry.order) discardUnsavedNotebook(key);
        },
        failed: (): NotebookText | undefined => {
            end();
            if (startedIn === resets) failedTexts.set(key, [...failedTexts.get(key) ?? [], text]);
            const latest = Math.max(unsavedNotebook(key)?.order ?? 0, lastSucceeded.get(key) ?? 0);
            if (startedIn !== resets || latest > entry.order) {
                entry.base.stop();
                return undefined;
            }
            discardUnsavedNotebook(key);
            set('unsaved', key, entry);
            return entry;
        },
    };
}

/** On sign-out: nothing is left for the next person at this browser. */
export function resetNotebookSaves(): void {
    resets++;
    lastSucceeded.clear();
    failedTexts.clear();
    const { saving, unsaved } = useNotebookSaves.getState();
    for (const entry of [...Object.values(saving), ...Object.values(unsaved)]) entry?.base.stop();
    useNotebookSaves.setState({ saving: {}, unsaved: {} });
}
