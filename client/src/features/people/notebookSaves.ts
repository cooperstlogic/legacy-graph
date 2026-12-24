import { create } from 'zustand';

/** Notebook texts being saved, by person. A save can outlive its editor (the user moved on),
 *  and until it lands the person's own data is older than what they wrote. Each save has its
 *  own entry object, so one that ends doesn't drop a later one's. */
export const useNotebookSaves = create<Record<string, { text: string } | undefined>>(() => ({}));

/** Notes that `text` is being saved. Returns what to call when that ends. */
export function noteNotebookSave(id: string, text: string): () => void {
    const entry = { text };
    useNotebookSaves.setState({ [id]: entry });
    return () => { if (useNotebookSaves.getState()[id] === entry) useNotebookSaves.setState({ [id]: undefined }); };
}
