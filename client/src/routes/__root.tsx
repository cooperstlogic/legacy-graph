import { createRootRoute, Outlet } from '@tanstack/react-router';
import { Toaster } from 'sonner';
import { HydrationProgress } from '@/shared/components/HydrationProgress';
import { ErrorFallback } from '@/shared/components/ErrorFallback';
import { GlobalNotFound } from '@/shared/components/GlobalNotFound';
import { Sidebar } from '@/shared/components/layout/Sidebar';
import { TopBar } from '@/shared/components/layout/TopBar';
import { CommandPalette } from '@/features/search/CommandPalette';
import { TopBarSlotProvider } from '@/shared/components/layout/TopBarSlot';
import { AuthGate } from '@/features/auth/AuthGate';
import { useBreakpoint } from '@/shared/lib/breakpoint';
import { useKeyboardInset } from '@/shared/lib/keyboardInset';
import { useUIStore } from '@/shared/store/uiStore';

/** Toasts sit clear of the safe areas: top-centre on phones (clear of bottom-docked bars such
 *  as the map's time slider), bottom-right from md up (SPECIFICATION.md §6.2.2). */
const TOAST_OFFSET = {
    top: 'calc(16px + env(safe-area-inset-top))',
    right: 'calc(24px + env(safe-area-inset-right))',
    bottom: 'calc(24px + env(safe-area-inset-bottom))',
    left: 'calc(24px + env(safe-area-inset-left))',
};
const TOAST_MOBILE_OFFSET = {
    top: 'calc(16px + env(safe-area-inset-top))',
    right: 'calc(16px + env(safe-area-inset-right))',
    bottom: 'calc(16px + env(safe-area-inset-bottom))',
    left: 'calc(16px + env(safe-area-inset-left))',
};

/**
 * The app frame (SPECIFICATION.md §6.2.2): the dynamic viewport's height, padded for the safe
 * areas, with `overflow: clip` (a clip box is not a scroll container, so focusing an
 * off-screen control can't leave it scrolled sideways).
 */
function AppFrame() {
    const breakpoint = useBreakpoint();
    const navCollapsed = useUIStore(s => s.navCollapsed);
    return (
        <div
            data-testid="app-frame"
            className="flex h-dvh w-full overflow-clip bg-background text-foreground pt-[env(safe-area-inset-top)] pr-[env(safe-area-inset-right)] pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)]"
        >
            {breakpoint !== 'mobile' && (
                <Sidebar labelled={breakpoint === 'desktop' && !navCollapsed} collapsible={breakpoint === 'desktop'} />
            )}

            {/* Main Content Area */}
            <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
                <TopBar />

                {/* Page Content */}
                <main className="min-h-0 flex-1 overflow-clip bg-muted/20">
                    <Outlet />
                </main>
            </div>
        </div>
    );
}

function AppToaster() {
    const breakpoint = useBreakpoint();
    return (
        <Toaster
            richColors
            position={breakpoint === 'mobile' ? 'top-center' : 'bottom-right'}
            offset={TOAST_OFFSET}
            mobileOffset={TOAST_MOBILE_OFFSET}
        />
    );
}

function App() {
    useKeyboardInset();
    return (
        <>
            <AppToaster />
            <AuthGate>
                <TopBarSlotProvider>
                    <HydrationProgress />
                    <CommandPalette />
                    <AppFrame />
                </TopBarSlotProvider>
            </AuthGate>
        </>
    );
}

export const Route = createRootRoute({
    component: App,
    errorComponent: ({ error, reset }) => <ErrorFallback error={error as Error} reset={reset} />,
    notFoundComponent: () => <GlobalNotFound />,
});
