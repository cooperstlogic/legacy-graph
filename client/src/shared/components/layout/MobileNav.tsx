import { useEffect, useRef } from 'react';
import { useRouterState } from '@tanstack/react-router';
import { Menu, Moon } from 'lucide-react';
import { Button } from '@/shared/ui/button';
import { Sheet, SheetContent, SheetTitle, SheetTrigger } from '@/shared/ui/sheet';
import { Switch } from '@/shared/ui/switch';
import { useUIStore } from '@/shared/store/uiStore';
import { NavFooterItems, NavLinks, NavStatus } from './NavItems';

/**
 * The phone's navigation (SPECIFICATION.md §6.2.2): a menu button that opens a drawer over the
 * page, with the nav as icon + label rows, a Dark mode switch and the status indicator. It
 * closes on navigation, Escape, the backdrop or its close button, and focus returns to the
 * menu button.
 */
export function MobileNav() {
    const open = useUIStore(s => s.navDrawerOpen);
    const setOpen = useUIStore(s => s.setNavDrawerOpen);
    const setSearchOpen = useUIStore(s => s.setSearchOpen);
    const theme = useUIStore(s => s.theme);
    const toggleTheme = useUIStore(s => s.toggleTheme);
    const menuButton = useRef<HTMLButtonElement>(null);
    // Search waits until the drawer has closed: opened during its exit, the two dialogs contend
    const searchAfterClose = useRef(false);

    // Any navigation closes it (a link in it, or back/forward)
    const pathname = useRouterState({ select: s => s.location.pathname });
    useEffect(() => { setOpen(false); }, [pathname, setOpen]);
    // Leaving the phone width unmounts it: don't come back to an open drawer
    useEffect(() => () => setOpen(false), [setOpen]);

    const close = () => setOpen(false);

    return (
        <Sheet open={open} onOpenChange={setOpen}>
            <SheetTrigger asChild>
                <Button ref={menuButton} variant="ghost" size="icon" className="shrink-0" aria-label="Open navigation">
                    <Menu className="h-5 w-5" />
                </Button>
            </SheetTrigger>
            <SheetContent
                side="left"
                className="w-72 max-w-[85vw]"
                aria-describedby={undefined}
                onCloseAutoFocus={(event) => {
                    if (!searchAfterClose.current) return;   // focus goes back to the menu button
                    searchAfterClose.current = false;
                    event.preventDefault();
                    // The palette returns focus here when it closes
                    menuButton.current?.focus();
                    setSearchOpen(true);
                }}
            >
                <div className="flex h-14 shrink-0 items-center gap-2 border-b border-border px-4">
                    <img src="/lg.svg" alt="" className="h-7 w-7" />
                    <span className="font-semibold">LegacyGraph</span>
                    <SheetTitle className="sr-only">Navigation</SheetTitle>
                </div>
                <nav aria-label="Main" className="flex min-h-0 flex-1 flex-col overflow-y-auto">
                    <div className="flex flex-col gap-1 px-2 py-3">
                        <NavLinks form="drawer" onNavigate={close} />
                    </div>
                    <div className="flex flex-col gap-1 border-t border-border px-2 py-3">
                        <NavFooterItems
                            form="drawer"
                            onNavigate={close}
                            onSearch={() => { searchAfterClose.current = true; close(); }}
                        />
                    </div>
                </nav>
                <div className="flex flex-col gap-1 border-t border-border px-2 py-2">
                    <label className="flex min-h-11 items-center gap-3 rounded-md px-3 text-sm font-medium text-muted-foreground">
                        <Moon className="h-5 w-5 shrink-0" />
                        <span className="flex-1">Dark mode</span>
                        <Switch checked={theme === 'dark'} onCheckedChange={toggleTheme} aria-label="Dark mode" />
                    </label>
                    <NavStatus form="drawer" />
                </div>
            </SheetContent>
        </Sheet>
    );
}
