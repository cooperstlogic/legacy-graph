import { Search } from 'lucide-react';
import { useRouterState } from '@tanstack/react-router';
import { useUIStore } from '@/shared/store/uiStore';
import { Button } from '@/shared/ui/button';
import { useTopBarSlotSetter } from '@/shared/components/layout/TopBarSlotContext';
import { useBreakpoint } from '@/shared/lib/breakpoint';
import { MobileNav } from './MobileNav';
import { PALETTE_HOTKEY_HINT } from './NavItems';

function usePageTitle(): string {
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
 * The top bar (SPECIFICATION.md §6.2.2): the phone's menu button, the page title, the page's
 * actions (TopBarActions) and the search button, at every width. One row that grows
 * (`min-h-14`, the actions wrap) rather than overflowing.
 */
export function TopBar() {
    const setSearchOpen = useUIStore(s => s.setSearchOpen);
    const pageTitle = usePageTitle();
    const setSlotEl = useTopBarSlotSetter();
    const breakpoint = useBreakpoint();

    return (
        <header className="flex min-h-14 shrink-0 items-center gap-2 border-b border-border bg-background px-4 py-2">
            {breakpoint === 'mobile' && <MobileNav />}
            <img src="/lg.svg" alt="LegacyGraph" className="hidden h-8 w-8 shrink-0 md:block" />
            <span className="shrink-0 text-base font-semibold text-foreground">{pageTitle}</span>
            {/* Page-specific actions injected here via TopBarActions portal */}
            <div ref={setSlotEl} className="flex min-w-0 flex-1 flex-wrap items-center gap-2" />
            <Button
                variant="ghost"
                size={breakpoint === 'desktop' ? 'sm' : 'icon'}
                className="shrink-0 text-muted-foreground"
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
