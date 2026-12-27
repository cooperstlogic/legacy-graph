import { forwardRef, useEffect, useRef, type ComponentProps, type ReactNode } from 'react';
import { Link, useLocation } from '@tanstack/react-router';
import {
    Network, Users, BookOpen, Image, Settings, Search, Globe, LogOut, LogIn, type LucideIcon,
} from 'lucide-react';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/shared/ui/tooltip';
import { cn } from '@/shared/lib/cn';
import { isGuestSession, useLogout, useSession } from '@/shared/api/auth';
import { useLoginRequest } from '@/shared/store/loginRequest';
import { useGitStatus, useStats, useSystemStatus } from '@/shared/api/hooks';
import { branchLabel } from '@/shared/lib/gitFormat';
import { navStatus } from '@/shared/lib/navStatus';
import { StatusDot } from '@/shared/components/StatusDot';

// The navigation's items (SPECIFICATION.md §6.2.2), shared by its three forms: the labelled
// desktop rail, the icon rail (tablet, and the collapsed desktop rail) and the phone's drawer.

/** labelled: icon + label rows (desktop rail). icons: icon-only with tooltips. drawer: the
 *  phone's labelled rows, sized for touch. */
export type NavForm = 'labelled' | 'icons' | 'drawer';

export const NAV_ITEMS: { icon: LucideIcon; label: string; to: string }[] = [
    { icon: Network, label: 'Graph', to: '/' },
    { icon: Globe, label: 'Map', to: '/map' },
    { icon: Users, label: 'People', to: '/people' },
    { icon: BookOpen, label: 'Stories', to: '/stories' },
    { icon: Image, label: 'Assets', to: '/assets' },
];

function rowClass(form: NavForm, className?: string) {
    return cn(
        'relative flex items-center gap-3 rounded-md px-3 text-sm font-medium text-muted-foreground transition-colors',
        'hover:bg-muted hover:text-foreground active:bg-muted/80 disabled:opacity-50',
        '[&.active]:bg-primary/10 [&.active]:text-primary',
        form === 'icons' ? 'justify-center py-2' : 'py-2',
        form === 'drawer' && 'min-h-11',
        className,
    );
}

/** In the icon form, wraps the row in a tooltip (shown on hover and on focus). */
function WithTooltip({ form, tip, children }: { form: NavForm; tip: ReactNode; children: ReactNode }) {
    if (form !== 'icons') return <>{children}</>;
    return (
        <Tooltip>
            <TooltipTrigger asChild>{children}</TooltipTrigger>
            <TooltipContent side="right">{tip}</TooltipContent>
        </Tooltip>
    );
}

/** The visible label: shown in the labelled forms, left out of the icon form (whose rows are
 *  named by aria-label). */
function RowLabel({ form, children }: { form: NavForm; children: ReactNode }) {
    if (form === 'icons') return null;
    return <span className="min-w-0 truncate">{children}</span>;
}

const NavButton = forwardRef<HTMLButtonElement, ComponentProps<'button'> & { form: NavForm }>(
    function NavButton({ form, className, ...props }, ref) {
        return <button ref={ref} type="button" className={rowClass(form, className)} {...props} />;
    },
);

/** Graph, Map, People, Stories, Assets. */
export function NavLinks({ form, onNavigate }: { form: NavForm; onNavigate?: () => void }) {
    // On a very low screen the rail scrolls: the open page's item is kept in view
    const pathname = useLocation({ select: l => l.pathname });
    const currentRef = useRef<HTMLAnchorElement>(null);
    const current = NAV_ITEMS.find(i => i.to === (`/${pathname.split('/')[1]}`))?.to;
    useEffect(() => {
        const show = () => currentRef.current?.scrollIntoView({ block: 'nearest' });
        show();
        window.addEventListener('resize', show);
        return () => window.removeEventListener('resize', show);
    }, [current]);
    return (
        <>
            {NAV_ITEMS.map(item => (
                <WithTooltip key={item.to} form={form} tip={item.label}>
                    <Link
                        ref={item.to === current ? currentRef : undefined}
                        to={item.to}
                        activeOptions={{ exact: item.to === '/' }}
                        onClick={onNavigate}
                        aria-label={form === 'icons' ? item.label : undefined}
                        className={rowClass(form)}
                    >
                        <item.icon className="h-5 w-5 shrink-0" />
                        <RowLabel form={form}>{item.label}</RowLabel>
                    </Link>
                </WithTooltip>
            ))}
        </>
    );
}

const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);

/** The palette's hotkey for this platform, for hints. */
export const PALETTE_HOTKEY_HINT = isMac ? '⌘K' : 'Ctrl K';

/** Search, Settings (hidden from guests), Sign in (guests) or Sign out (signed-in users). */
export function NavFooterItems({ form, onSearch, onNavigate }: {
    form: NavForm;
    onSearch: () => void;
    /** Called before a nav row acts (the drawer closes). */
    onNavigate?: () => void;
}) {
    const { data: session } = useSession();
    const logout = useLogout();
    const isGuest = isGuestSession(session);
    const requestLogin = useLoginRequest(s => s.request);
    // Shares Settings' git status query: no extra requests. Guests can't see it.
    const { data: git } = useGitStatus({ enabled: !isGuest });
    const hasUncommitted = !!git && (git.dirty || git.hasPending);
    const branch = git?.lastCommit ? branchLabel(git.branch) : null;

    return (
        <>
            <WithTooltip form={form} tip={<>Search <kbd className="ml-1 font-mono text-[10px]">/</kbd> <kbd className="font-mono text-[10px]">{PALETTE_HOTKEY_HINT}</kbd></>}>
                <NavButton form={form} onClick={onSearch} aria-label="Search">
                    <Search className="h-5 w-5 shrink-0" />
                    <RowLabel form={form}>Search</RowLabel>
                </NavButton>
            </WithTooltip>

            {!isGuest && (
                <WithTooltip form={form} tip={<>
                    Settings
                    {branch && <span className="ml-1.5 font-mono text-[10px] opacity-70">{branch}</span>}
                    {hasUncommitted && <span className="ml-1.5 text-amber-500">• uncommitted changes</span>}
                </>}>
                    <Link
                        to="/settings"
                        onClick={onNavigate}
                        aria-label={hasUncommitted ? 'Settings (uncommitted changes)' : 'Settings'}
                        className={rowClass(form)}
                    >
                        <span className="relative shrink-0">
                            <Settings className="h-5 w-5" />
                            {hasUncommitted && (
                                <span
                                    data-testid="git-dirty-indicator"
                                    aria-hidden="true"
                                    className="absolute -top-0.5 -right-0.5 h-2 w-2 rounded-full bg-amber-500 ring-2 ring-card"
                                />
                            )}
                        </span>
                        <RowLabel form={form}>Settings</RowLabel>
                        {form !== 'icons' && branch && (
                            <span className="ml-auto min-w-0 truncate font-mono text-xs font-normal text-muted-foreground">
                                {branch}
                            </span>
                        )}
                    </Link>
                </WithTooltip>
            )}

            {isGuest && (
                <WithTooltip form={form} tip="Sign in (browsing as a guest)">
                    <NavButton form={form} onClick={() => { onNavigate?.(); requestLogin(); }} aria-label="Sign in">
                        <LogIn className="h-5 w-5 shrink-0" />
                        <RowLabel form={form}>Sign in</RowLabel>
                    </NavButton>
                </WithTooltip>
            )}

            {session?.username && (
                <WithTooltip form={form} tip={`Sign out ${session.username}`}>
                    <NavButton
                        form={form}
                        onClick={() => { onNavigate?.(); logout.mutate(); }}
                        disabled={logout.isPending}
                        aria-label="Sign out"
                        // No room for it on a phone turned sideways: Settings → Account has it too
                        className={form === 'icons' ? 'short-touch:hidden' : undefined}
                    >
                        <LogOut className="h-5 w-5 shrink-0" />
                        <RowLabel form={form}>Sign out</RowLabel>
                        {form !== 'icons' && (
                            <span className="ml-auto min-w-0 truncate text-xs font-normal text-muted-foreground">
                                {session.username}
                            </span>
                        )}
                    </NavButton>
                </WithTooltip>
            )}
        </>
    );
}

/** The system status indicator at the foot of the navigation: the state's dot and the people
 *  count; on the icon rail the dot alone, with both in its tooltip and accessible name. */
export function NavStatus({ form }: { form: NavForm }) {
    const status = useSystemStatus();
    const ready = status.data?.hydrationState === 'ready';
    // The people count, guest-aware (GET /api/stats leaves out what a guest can't see)
    const { data: stats } = useStats({ enabled: ready });
    const { state, label, count } = navStatus(
        { isLoading: status.isLoading, isError: status.isError, hydrationState: status.data?.hydrationState },
        stats?.totalPeople,
    );

    if (form === 'icons') {
        const name = count ? `${label}, ${count}` : label;
        return (
            <Tooltip>
                <TooltipTrigger asChild>
                    <div role="status" tabIndex={0} aria-label={name} className="flex h-9 w-9 short-touch:h-5 items-center justify-center rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring">
                        <StatusDot state={state} />
                        {/* A live region announces its text, not its name */}
                        <span className="sr-only">{name}</span>
                    </div>
                </TooltipTrigger>
                <TooltipContent side="right">{count ? `${label} · ${count}` : label}</TooltipContent>
            </Tooltip>
        );
    }
    return (
        <div role="status" className="flex min-w-0 items-center gap-2 px-3 py-2 text-xs text-muted-foreground">
            {/* Named by the state only beside a count; otherwise the text says the state */}
            <StatusDot state={state} label={count ? label : undefined} />
            <span className="truncate">{count ?? label}</span>
        </div>
    );
}
