import { toast } from 'sonner';
import { Button } from '@/shared/ui/button';
import {
    Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '@/shared/ui/dialog';

interface ConflictDialogProps {
    open: boolean;
    /** What was edited, e.g. "this story" or "the notebook". */
    subject: string;
    /** Who changed it and when (describeConflict). */
    changedBy: string;
    theirs: string;
    mine: string;
    busy?: boolean;
    /** Save the user's text over the other version. */
    onOverwrite: () => void;
    /** Drop the user's text and show the other version (it is copied to the clipboard first). */
    onKeepTheirs: () => void;
    /** Close without choosing: the user's text stays in the editor, unsaved. */
    onClose: () => void;
}

async function copyText(text: string): Promise<boolean> {
    try {
        await navigator.clipboard.writeText(text);
        return true;
    } catch {
        return false;
    }
}

/**
 * Shown when a save of long-form text gets 409 CONFLICT (SPECIFICATION.md §5.5): someone else
 * saved first. Never discards the user's text without copying it.
 */
export function ConflictDialog({
    open, subject, changedBy, theirs, mine, busy, onOverwrite, onKeepTheirs, onClose,
}: ConflictDialogProps) {
    const handleCopy = async () => {
        if (await copyText(mine)) toast.success('Your text was copied to the clipboard.');
        else toast.error('Could not copy to the clipboard. Select the text and copy it yourself.');
    };

    const handleKeepTheirs = async () => {
        const copied = await copyText(mine);
        toast.info(copied
            ? 'Showing their version. Your text was copied to the clipboard.'
            : 'Showing their version. Your text could not be copied to the clipboard.');
        onKeepTheirs();
    };

    return (
        <Dialog open={open} onOpenChange={(next) => { if (!next) onClose(); }}>
            <DialogContent className="max-w-3xl" data-testid="conflict-dialog">
                <DialogHeader>
                    <DialogTitle>Someone else changed {subject}</DialogTitle>
                    <DialogDescription>
                        {changedBy}, after you started editing. Your changes have not been saved yet.
                    </DialogDescription>
                </DialogHeader>
                <div className="grid gap-3 sm:grid-cols-2">
                    <label className="flex flex-col gap-1 text-xs font-medium text-muted-foreground">
                        Their version
                        <textarea
                            readOnly
                            value={theirs}
                            aria-label="Their version"
                            className="h-56 resize-none rounded-md border bg-muted/40 p-2 font-mono text-xs text-foreground"
                        />
                    </label>
                    <label className="flex flex-col gap-1 text-xs font-medium text-muted-foreground">
                        Your version
                        <textarea
                            readOnly
                            value={mine}
                            aria-label="Your version"
                            className="h-56 resize-none rounded-md border bg-background p-2 font-mono text-xs text-foreground"
                        />
                    </label>
                </div>
                <DialogFooter className="gap-2 sm:gap-0 sm:justify-between">
                    <Button variant="ghost" onClick={handleCopy} disabled={busy}>Copy my text</Button>
                    <div className="flex flex-col-reverse gap-2 sm:flex-row">
                        <Button variant="outline" onClick={handleKeepTheirs} disabled={busy}>Keep theirs</Button>
                        <Button variant="destructive" onClick={onOverwrite} disabled={busy}>
                            {busy ? 'Saving…' : 'Overwrite with mine'}
                        </Button>
                    </div>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}
