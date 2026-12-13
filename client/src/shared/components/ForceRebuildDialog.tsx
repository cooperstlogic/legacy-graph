import {
    AlertDialog,
    AlertDialogAction,
    AlertDialogCancel,
    AlertDialogContent,
    AlertDialogDescription,
    AlertDialogFooter,
    AlertDialogHeader,
    AlertDialogTitle,
} from '@/shared/ui/alert-dialog';
import {
    REBUILD_CONFIRM_DESCRIPTION,
    REBUILD_CONFIRM_TITLE,
    runForceRebuild,
} from '@/shared/lib/useForceRebuild';

/**
 * Asks before a Force Rebuild: Settings → Cache Management and the Command Palette
 * (SPECIFICATION.md §6.4, §6.12). Cancel has the focus, so Enter does not rebuild by accident.
 */
export function ForceRebuildDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
    return (
        <AlertDialog open={open} onOpenChange={onOpenChange}>
            <AlertDialogContent>
                <AlertDialogHeader>
                    <AlertDialogTitle>{REBUILD_CONFIRM_TITLE}</AlertDialogTitle>
                    <AlertDialogDescription>{REBUILD_CONFIRM_DESCRIPTION}</AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter>
                    <AlertDialogCancel>Cancel</AlertDialogCancel>
                    <AlertDialogAction onClick={() => { void runForceRebuild(); }}>Rebuild</AlertDialogAction>
                </AlertDialogFooter>
            </AlertDialogContent>
        </AlertDialog>
    );
}
