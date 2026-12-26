import { PanelLeftClose, PanelLeftOpen } from 'lucide-react';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/shared/ui/tooltip';
import { useUIStore } from '@/shared/store/uiStore';
import { cn } from '@/shared/lib/cn';
import { NavFooterItems, NavLinks, NavStatus } from './NavItems';

/**
 * The navigation rail (SPECIFICATION.md §6.2.2) on tablets and desktops: icons and labels on
 * the desktop, collapsible to icons by the toggle at its foot (kept in uiStore); icons with
 * tooltips on tablets. Phones get the drawer instead (MobileNav).
 */
export function Sidebar({ labelled, collapsible }: {
    /** Icons and labels (the expanded desktop rail); otherwise icons only. */
    labelled: boolean;
    /** Show the collapse toggle (desktop only). */
    collapsible: boolean;
}) {
    const toggleNavCollapsed = useUIStore(s => s.toggleNavCollapsed);
    const setSearchOpen = useUIStore(s => s.setSearchOpen);
    const form = labelled ? 'labelled' : 'icons';
    const toggleName = labelled ? 'Collapse navigation' : 'Expand navigation';

    return (
        <nav
            aria-label="Main"
            className={cn(
                'flex h-full shrink-0 flex-col border-r border-border bg-card z-20',
                labelled ? 'w-56' : 'w-16',
            )}
        >
            <TooltipProvider delayDuration={0}>
                <div className="flex flex-1 flex-col gap-1 overflow-y-auto px-2 py-4 short-touch:gap-0 short-touch:py-1">
                    <NavLinks form={form} />
                </div>

                <div className="flex flex-col gap-1 border-t border-border px-2 py-3 short-touch:gap-0 short-touch:py-0">
                    <NavFooterItems form={form} onSearch={() => setSearchOpen(true)} />
                </div>

                <div className={cn(
                    'flex gap-1 border-t border-border px-2 py-2 short-touch:py-0',
                    labelled ? 'items-center justify-between' : 'flex-col items-center',
                )}>
                    <NavStatus form={form} />
                    {collapsible && (
                        <Tooltip>
                            <TooltipTrigger asChild>
                                <button
                                    type="button"
                                    onClick={toggleNavCollapsed}
                                    aria-label={toggleName}
                                    aria-expanded={labelled}
                                    className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                                >
                                    {labelled ? <PanelLeftClose className="h-4 w-4" /> : <PanelLeftOpen className="h-4 w-4" />}
                                </button>
                            </TooltipTrigger>
                            <TooltipContent side="right">{toggleName}</TooltipContent>
                        </Tooltip>
                    )}
                </div>
            </TooltipProvider>
        </nav>
    );
}
