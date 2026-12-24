import { create } from 'zustand';

// Notebook texts that are not in the person's own data yet. They are kept outside the page,
// because a save can outlive its editor: the user may have moved on.

interface UnsavedNotebook {
    text: string;
    /** Version the text was written from (§5.5). */
    base: string | null;
}

interface NotebookSaves {
    /** Being saved, by person. Each save has its own object, so one that ends doesn't drop a
     *  later one's. */
    saving: Record<string, { text: string } | undefined>;
    /** Failed after the user had moved on: the next edit starts from it. */
    unsaved: Record<string, UnsavedNotebook | undefined>;
}

export const useNotebookSaves = create<NotebookSaves>(() => ({ saving: {}, unsaved: {} }));

const setSaving = (id: string, entry: { text: string } | undefined) =>
    useNotebookSaves.setState(s => ({ saving: { ...s.saving, [id]: entry } }));

/** Notes that `text` is being saved. Returns what to call when that ends. */
export function noteNotebookSave(id: string, text: string): () => void {
    const entry = { text };
    setSaving(id, entry);
    return () => { if (useNotebookSaves.getState().saving[id] === entry) setSaving(id, undefined); };
}

export function keepUnsavedNotebook(id: string, unsaved: UnsavedNotebook): void {
    useNotebookSaves.setState(s => ({ unsaved: { ...s.unsaved, [id]: unsaved } }));
}

/** The text of a failed save, once. */
export function takeUnsavedNotebook(id: string): UnsavedNotebook | undefined {
    const unsaved = useNotebookSaves.getState().unsaved[id];
    if (unsaved) useNotebookSaves.setState(s => ({ unsaved: { ...s.unsaved, [id]: undefined } }));
    return unsaved;
}
