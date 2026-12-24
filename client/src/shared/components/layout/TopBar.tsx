import { Search } from 'lucide-react';
import { useRouterState } from '@tanstack/react-router';
import { useUIStore } from '@/shared/store/uiStore';
import { Button } from '@/shared/ui/button';
import { useTopBarSlotHost } from './TopBarSlot';
import { useBreakpoint } from '@/shared/lib/breakpoint';
import { MobileNav } from './MobileNav';
import { PALETTE_HOTKEY_HINT } from './NavItems';
import { TOP_BAR_TITLE_CLASS } from './topBarStyles';

/** The title while no PageShell is mounted (a lazy route still loading). */
function useFallbackTitle(): string {
    const { location } = useRouterState();
    const path = location.pathname;
    if (path === '/') return 'Graph';
    if (path.startsWith('/people')) return 'People';
    if (path.startsWith('/stories')) return 'Stories';
    if (path.startsWith('/assets')) return 'Assets';
    if (path.startsWith('/map')) return 'Map';
    if (path.startsWith('/import')) return 'Import';
    if (path.startsWith('/settings')) return 'Settings';
    if (path.startsWith('/search')) return 'Search';
    return 'LegacyGraph';
}

/**
 * The top bar (SPECIFICATION.md §6.2.2): the phone's menu button, the logo, the page's slot
 * and the search button, at every width. PageShell fills the slot (back link, title, toolbar,
 * actions); pages never write to it themselves. One row that grows (`min-h-14`, the toolbar
 * wraps) rather than overflowing.
 */
export function TopBar() {
    const setSearchOpen = useUIStore(s => s.setSearchOpen);
    const fallbackTitle = useFallbackTitle();
    const { setSlotEl, filled } = useTopBarSlotHost();
    const breakpoint = useBreakpoint();

    return (
        <header className="flex min-h-14 shrink-0 items-center gap-2 border-b border-border bg-background px-4 py-2">
            {breakpoint === 'mobile' && <MobileNav />}
            <img src="/lg.svg" alt="LegacyGraph" className="hidden h-8 w-8 shrink-0 md:block" />
            {!filled && <h1 className={TOP_BAR_TITLE_CLASS}>{fallbackTitle}</h1>}
            {/* PageShell renders the page's back link, title, toolbar and actions here. `contents`,
                so they take part in this row's layout as if they were its own children. */}
            <div ref={setSlotEl} data-testid="top-bar-page-slot" className="contents" />
            <Button
                variant="ghost"
                size={breakpoint === 'desktop' ? 'sm' : 'icon'}
                className="ml-auto shrink-0 text-muted-foreground"
                onClick={() => setSearchOpen(true)}
                aria-label="Search"
            >
                <Search className="h-5 w-5" />
                {breakpoint === 'desktop' && (
                    <kbd aria-hidden="true" className="rounded border border-border bg-muted px-1.5 font-mono text-[10px] font-medium">
                        {PALETTE_HOTKEY_HINT}
                    </kbd>
                )}
            </Button>
        </header>
    );
}
