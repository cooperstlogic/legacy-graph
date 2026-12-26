import { ZoomIn } from 'lucide-react';
import { ActionMenu, type MenuAction } from '@/shared/components/ActionMenu';
import { cn } from '@/shared/lib/cn';

// A photo card's actions (SPECIFICATION.md §6.2.2 Touch rules). With only a mouse they are round
// buttons over the photo, on hover or focus. Where the screen can be touched, the photo itself is
// the button that opens it, and the other actions are in one "⋯" menu, which goes below the photo.

interface CardPhotoActionsProps {
    /** What opening it is called ("View details"). */
    openLabel: string;
    onOpen: () => void;
    actions: MenuAction[];
}

/** Goes over the photo, inside its `group`. */
export function CardPhotoActions({ openLabel, onOpen, actions }: CardPhotoActionsProps) {
    const round = 'p-1.5 rounded-full bg-white/20 text-white';
    return (
        <>
            <button type="button" aria-label={openLabel} onClick={onOpen} className="absolute inset-0 mouse:hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset focus-visible:outline-hidden" />
            <div className="reveal-on-hover absolute inset-0 flex items-center justify-center gap-2 bg-black/50 touch:hidden">
                <button type="button" title={openLabel} onClick={onOpen} className={cn(round, 'hover:bg-white/30')}>
                    <ZoomIn className="h-4 w-4" />
                </button>
                {actions.map(({ label, icon: Icon, onClick, destructive, disabled }) => (
                    <button key={label} type="button" title={label} onClick={onClick} disabled={disabled} className={cn(round, destructive ? 'hover:bg-red-500/70' : 'hover:bg-white/30')}>
                        <Icon className="h-4 w-4" />
                    </button>
                ))}
            </div>
        </>
    );
}

/** Goes below the photo or beside the card's title; nothing when there are no other actions. */
export function CardMenu({ subject, actions, className }: { subject: string; actions: MenuAction[]; className?: string }) {
    if (actions.length === 0) return null;
    return <ActionMenu name={`Actions for ${subject}`} actions={actions} className={cn('relative shrink-0 text-muted-foreground mouse:hidden', className)} />;
}
