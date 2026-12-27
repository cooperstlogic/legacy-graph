import { useRef, type ComponentProps, type MouseEvent } from 'react';
import { MoreHorizontal, type LucideIcon } from 'lucide-react';
import { Button } from '@/shared/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/shared/ui/dropdown-menu';

export interface MenuAction {
    label: string;
    icon: LucideIcon;
    onClick: () => void;
    disabled?: boolean;
    destructive?: boolean;
}

/** A menu closes when a finger goes down outside it, and the page works again before that finger
 *  is lifted. Without this, the tap that closes the menu is also one on what is under it: the
 *  browser makes its mouse events (press, release, click) when the finger is lifted. */
function endThisTap() {
    const end = (event: Event) => {
        if (event.type === 'touchend' && event.cancelable) event.preventDefault();
        window.removeEventListener('touchend', end, true);
        window.removeEventListener('touchcancel', end, true);
        window.removeEventListener('pointerdown', end, true);
    };
    window.addEventListener('touchend', end, { capture: true, passive: false });
    window.addEventListener('touchcancel', end, true);
    // The next tap: this one made no touches (some pens)
    window.addEventListener('pointerdown', end, true);
}

/** A "⋯" button with a menu of actions; `name` is its accessible name. */
export function ActionMenu({ actions, name, ...button }: { actions: MenuAction[]; name: string } & Omit<ComponentProps<typeof Button>, 'name'>) {
    // A menu item's action runs once the menu has closed and given focus back to its button, so
    // a dialog the action opens returns focus there when it closes
    const pending = useRef<(() => void) | null>(null);
    // The menu is a child of what it is in for React, though not on the page: a tap on an item is
    // not also a tap on the card
    const stop = (event: MouseEvent) => event.stopPropagation();
    return (
        <DropdownMenu>
            <DropdownMenuTrigger asChild>
                <Button variant="ghost" size="icon" aria-label={name} onClick={stop} {...button}>
                    <MoreHorizontal className="h-5 w-5" />
                </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent
                align="end"
                onClick={stop}
                onPointerDownOutside={(event) => { if (event.detail.originalEvent.pointerType !== 'mouse') endThisTap(); }}
                onCloseAutoFocus={() => {
                    const run = pending.current;
                    pending.current = null;
                    run?.();
                }}
            >
                {actions.map(action => (
                    <DropdownMenuItem
                        key={action.label}
                        variant={action.destructive ? 'destructive' : 'default'}
                        onSelect={() => { pending.current = action.onClick; }}
                        disabled={action.disabled}
                    >
                        <action.icon />
                        {action.label}
                    </DropdownMenuItem>
                ))}
            </DropdownMenuContent>
        </DropdownMenu>
    );
}
