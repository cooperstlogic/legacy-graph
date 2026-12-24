import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react';
import { Pencil } from 'lucide-react';
import { MilkdownEditor, type MilkdownEditorHandle } from '@/shared/components/MilkdownEditor';
import { Button } from '@/shared/ui/button';

interface NotebookPaneProps {
    editorRef: RefObject<MilkdownEditorHandle | null>;
    editing: boolean;
    /** The text being edited, held by the page so it outlives this pane. */
    draft: string;
    /** Changes when the editor must start over: it reads its text only when it is created. */
    editorKey: string;
    saved: string;
    canEdit: boolean;
    onDraftChange: (markdown: string) => void;
    /** The editor's text as this pane unmounts, while editing. */
    onHandOver: (markdown: string) => void;
    onEdit: () => void;
    onSave: () => void;
    onCancel: () => void;
}

/** The person's notebook (SPECIFICATION.md §6.5.4, §6.9.5): read-only until Edit is clicked. */
export function NotebookPane({
    editorRef, editing, draft, editorKey, saved, canEdit, onDraftChange, onHandOver, onEdit, onSave, onCancel,
}: NotebookPaneProps) {
    // Switching tabs or closing the drawer unmounts the editor, and its onChange is debounced:
    // hand over the last moments' typing before it goes. A layout effect, because its cleanup
    // runs before the editor's own.
    const latest = useRef({ editing, onHandOver, editorKey });
    useEffect(() => { latest.current = { editing, onHandOver, editorKey }; }, [editing, onHandOver, editorKey]);
    useLayoutEffect(() => () => {
        const markdown = editorRef.current?.getMarkdown();
        if (latest.current.editing && markdown != null) latest.current.onHandOver(markdown);
    }, [editorRef]);

    return (
        <div className="flex flex-col gap-3">
            <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">Notes</span>
                {editing ? (
                    <div className="flex gap-1">
                        <Button size="sm" className="h-6 px-2 text-xs" onClick={onSave}>Save</Button>
                        <Button size="sm" variant="outline" className="h-6 px-2 text-xs" onClick={onCancel}>Cancel</Button>
                    </div>
                ) : canEdit && (
                    <Button size="sm" variant="ghost" className="h-6 px-2 text-xs gap-1" onClick={onEdit}>
                        <Pencil className="h-3 w-3" /> Edit
                    </Button>
                )}
            </div>
            <MilkdownEditor
                key={editorKey}
                ref={editorRef}
                content={editing ? draft : saved}
                // Debounced: a replaced editor can still report its last text
                onChange={(markdown) => { if (latest.current.editorKey === editorKey) onDraftChange(markdown); }}
                readOnly={!editing}
                enableMentions={false}
                className="rounded-md border border-input bg-transparent text-sm"
            />
            {!editing && !saved && (
                <p className="text-sm text-muted-foreground italic">No notebook entries. Click Edit to add notes.</p>
            )}
        </div>
    );
}
