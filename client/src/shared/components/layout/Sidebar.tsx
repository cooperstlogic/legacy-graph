import { Link } from '@tanstack/react-router';
import { Network, Users, BookOpen, Image, Settings, Search, Globe, LogOut, LogIn } from 'lucide-react';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/shared/ui/tooltip';
import { useUIStore } from '@/shared/store/uiStore';
import { cn } from '@/shared/lib/cn';
import { isGuestSession, useSession, useLogout } from '@/shared/api/auth';
import { useLoginRequest } from '@/shared/store/loginRequest';
import { useGitStatus } from '@/shared/api/hooks';
import { branchLabel } from '@/shared/lib/gitFormat';

const navItems = [
    { icon: Network, label: 'Graph', to: '/' },
    { icon: Globe, label: 'Map', to: '/map' },
    { icon: Users, label: 'People', to: '/people' },
    { icon: BookOpen, label: 'Stories', to: '/stories' },
    { icon: Image, label: 'Assets', to: '/assets' },
];

export function Sidebar() {
    const { sidebarOpen, toggleSidebar, setSearchOpen } = useUIStore();
    const { data: session } = useSession();
    const logout = useLogout();
    const isGuest = isGuestSession(session);
    const requestLogin = useLoginRequest(s => s.request);
    // Shares Settings' git status query: no extra requests. Guests can't see it.
    const { data: git } = useGitStatus({ enabled: !isGuest });
    const hasUncommitted = !!git && (git.dirty || git.hasPending);

    function handleNavClick() {
        if (window.innerWidth < 768) {
            toggleSidebar();
        }
    }

    return (
        <div className={cn(
            'flex-col w-16 h-full bg-card border-r border-border z-20 shrink-0',
            sidebarOpen ? 'flex' : 'hidden md:flex',
        )}>
            {/* Nav items */}
            <div className="flex-1 flex flex-col py-4 px-2 gap-2 overflow-y-auto">
                <TooltipProvider delayDuration={0}>
                    {navItems.map((item) => (
                        <Tooltip key={item.to}>
                            <TooltipTrigger asChild>
                                <Link
                                    to={item.to}
                                    onClick={handleNavClick}
                                    className="flex items-center justify-center rounded-md px-3 py-2 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground active:bg-muted/80 [&.active]:bg-primary/10 [&.active]:text-primary"
                                >
                                    <item.icon className="h-5 w-5 shrink-0" />
                                </Link>
                            </TooltipTrigger>
                            <TooltipContent side="right">{item.label}</TooltipContent>
                        </Tooltip>
                    ))}
                </TooltipProvider>
            </div>

            {/* Bottom: search + settings */}
            <div className="flex flex-col py-4 px-2 gap-2 border-t border-border">
                <TooltipProvider delayDuration={0}>
                    <Tooltip>
                        <TooltipTrigger asChild>
                            <button
                                onClick={() => setSearchOpen(true)}
                                className="flex items-center justify-center rounded-md px-3 py-2 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground active:bg-muted/80"
                                aria-label="Search"
                            >
                                <Search className="h-5 w-5 shrink-0" />
                            </button>
                        </TooltipTrigger>
                        <TooltipContent side="right">Search <kbd className="ml-1 font-mono text-[10px]">/</kbd></TooltipContent>
                    </Tooltip>
                    {!isGuest && <Tooltip>
                        <TooltipTrigger asChild>
                            <Link
                                to="/settings"
                                onClick={handleNavClick}
                                aria-label={hasUncommitted ? 'Settings (uncommitted changes)' : 'Settings'}
                                className="relative flex items-center justify-center rounded-md px-3 py-2 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground active:bg-muted/80 [&.active]:bg-primary/10 [&.active]:text-primary"
                            >
                                <Settings className="h-5 w-5 shrink-0" />
                                {hasUncommitted && (
                                    <span
                                        data-testid="git-dirty-indicator"
                                        aria-hidden="true"
                                        className="absolute top-1.5 right-2.5 h-2 w-2 rounded-full bg-amber-500 ring-2 ring-card"
                                    />
                                )}
                            </Link>
                        </TooltipTrigger>
                        <TooltipContent side="right">
                            Settings
                            {git && git.lastCommit && (
                                <span className="ml-1.5 font-mono text-[10px] opacity-70">{branchLabel(git.branch)}</span>
                            )}
                            {hasUncommitted && <span className="ml-1.5 text-amber-500">• uncommitted changes</span>}
                        </TooltipContent>
                    </Tooltip>}
                    {isGuest && (
                        <Tooltip>
                            <TooltipTrigger asChild>
                                <button
                                    onClick={requestLogin}
                                    className="flex items-center justify-center rounded-md px-3 py-2 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground active:bg-muted/80"
                                    aria-label="Sign in"
                                >
                                    <LogIn className="h-5 w-5 shrink-0" />
                                </button>
                            </TooltipTrigger>
                            <TooltipContent side="right">Sign in (browsing as a guest)</TooltipContent>
                        </Tooltip>
                    )}
                    {session?.username && (
                        <Tooltip>
                            <TooltipTrigger asChild>
                                <button
                                    onClick={() => logout.mutate()}
                                    disabled={logout.isPending}
                                    className="flex items-center justify-center rounded-md px-3 py-2 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground active:bg-muted/80"
                                    aria-label="Sign out"
                                >
                                    <LogOut className="h-5 w-5 shrink-0" />
                                </button>
                            </TooltipTrigger>
                            <TooltipContent side="right">Sign out {session.username}</TooltipContent>
                        </Tooltip>
                    )}
                </TooltipProvider>
            </div>
        </div>
    );
}
