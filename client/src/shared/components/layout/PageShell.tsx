import { createContext, useContext, useEffect, type CSSProperties, type MouseEvent, type ReactNode, type Ref } from 'react';
import { useLocation, useRouter } from '@tanstack/react-router';
import { ArrowLeft } from 'lucide-react';
import { cn } from '@/shared/lib/cn';
import { nameLocation, previousPage } from '@/shared/lib/navTrail';
import { actionKeys } from '@/shared/lib/returnFocus';
import { useBreakpoint } from '@/shared/lib/breakpoint';
import { Button } from '@/shared/ui/button';
import { ActionMenu, type MenuAction } from '@/shared/components/ActionMenu';
import { TopBarSlotPortal } from './TopBarSlot';
import { TOP_BAR_TITLE_CLASS } from './topBarStyles';

/** A page action: the primary action, or one of the secondary actions. Its label is the visible
 *  text, and the accessible name where only the icon shows. */
export interface PageAction extends MenuAction {
    /** On phones, in a footer that stays visible instead of the top bar or its "⋯" menu
     *  (the story editor's Save and Discard). */
    footer?: boolean;
    /** On tablets, in the "⋯" menu as on phones: for a page with more actions than fit there. */
    menuOnTablet?: boolean;
}

/** The page body's width on wide screens: 720 px, 1400 px, or the whole width. */
export type PageMaxWidth = 'reading' | 'content' | 'full';

const MAX_WIDTH_CLASS: Record<PageMaxWidth, string> = {
    reading: 'max-w-[720px]',
    content: 'max-w-[1400px]',
    full: '',
};

const PageWidth = createContext<PageMaxWidth>('full');

/** The page's content at its `maxWidth`, centered. `PageShell` renders it, except on a page with a
 *  scroller of its own (`ownScroller`), which puts it inside that: the scrollbar stays at the
 *  window's edge. */
export function PageColumn({ className, style, children }: { className?: string; style?: CSSProperties; children: ReactNode }) {
    return (
        <div data-testid="page-body-column" className={cn('mx-auto w-full', MAX_WIDTH_CLASS[useContext(PageWidth)], className)} style={style}>
            {children}
        </div>
    );
}

interface PageShellProps {
    /** The top bar title: the page's one h1. */
    title: string;
    /** Shows a link back, before the title: to the page the user came from, as they left it, or to
     *  this parent page when there is none (Story → Stories, Person → People). */
    back?: { label: string; to: '/stories' | '/people' };
    /** One button, always visible; icon-only on phones. */
    primaryAction?: PageAction;
    /** Next to the primary action from md up (`menuOnTablet`: on desktop); in a "⋯" menu on phones. */
    secondaryActions?: PageAction[];
    /** The page's search field (or person pickers). In the top bar from md up; on phones full width in
     *  the toolbar row, sharing it when there are two. */
    search?: ReactNode;
    /** Filters, sorts, mode switches, summaries. In the top bar from md up (wrapping); a chip
     *  row that scrolls sideways inside itself on phones. */
    toolbar?: ReactNode;
    /** The body's width on wide screens. Default 'full'. */
    maxWidth?: PageMaxWidth;
    /** The page scrolls its content itself, in a `PageColumn` inside its own scroller. */
    ownScroller?: boolean;
    /** Applied to the body region, which scrolls by default ("flex-1 overflow-auto"). */
    bodyClassName?: string;
    /** Forwarded to the body div — e.g. when a virtualizer needs the scroll container. */
    bodyRef?: Ref<HTMLDivElement>;
    children: ReactNode;
    /** Modal layer — dialogs, lightboxes, etc. Rendered as siblings after the body. */
    overlays?: ReactNode;
}

/** The link back: one step (or a few, over states of this same page) in the tab's history, so the
 *  page before comes back as it was. */
function BackLink({ parent, index, pathname, iconOnly }: { parent: { label: string; to: string }; index: number; pathname: string; iconOnly: boolean }) {
    const router = useRouter();
    const previous = previousPage(index, pathname);
    const label = previous?.title ?? parent.label;
    const onClick = (e: MouseEvent) => {
        // A new tab or window: the link's address
        if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
        e.preventDefault();
        if (previous) router.history.go(-previous.steps);
        else void router.navigate({ to: parent.to });
    };
    return (
        <a
            href={previous?.href ?? parent.to}
            onClick={onClick}
            aria-label={`Back to ${label}`}
            title={iconOnly ? undefined : `Back to ${label}`}
            className="-ml-1 inline-flex h-9 min-w-9 pointer-coarse:min-w-11 shrink-0 items-center justify-center gap-1 rounded-md px-1.5 text-sm text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
        >
            <ArrowLeft className="h-4 w-4 shrink-0" />
            {!iconOnly && <span className="max-w-20 truncate xl:max-w-32">{label}</span>}
        </a>
    );
}

/**
 * Every page's frame (SPECIFICATION.md §6.2.2 Page anatomy). It owns the page's part of the
 * top bar (back link, title, toolbar, primary and secondary actions), the phone's toolbar row
 * below it, the body at its max width, the phone's footer for actions that must stay in view,
 * and an overlay layer for modals.
 */
export function PageShell({
    title, back, primaryAction, secondaryActions = [], search, toolbar, maxWidth = 'full', ownScroller = false,
    bodyClassName, bodyRef, children, overlays,
}: PageShellProps) {
    const breakpoint = useBreakpoint();
    const mobile = breakpoint === 'mobile';
    const { pathname, state: { __TSR_index: index } } = useLocation();
    // What back links to this page call it
    useEffect(() => nameLocation(index, pathname, title), [index, pathname, title]);
    // On phones some actions are in the footer; the rest stay in the top bar and its menu
    const barPrimary = mobile && primaryAction?.footer ? undefined : primaryAction;
    const barSecondary = mobile ? secondaryActions.filter(action => !action.footer) : secondaryActions;
    const inMenu = barSecondary.filter(action => mobile || (breakpoint === 'tablet' && action.menuOnTablet));
    const footerActions = mobile ? [...secondaryActions, ...(primaryAction ? [primaryAction] : [])].filter(action => action.footer) : [];

    return (
        <div className="flex h-full min-h-0 flex-col overflow-clip">
            <TopBarSlotPortal>
                {back && <BackLink parent={back} index={index} pathname={pathname} iconOnly={mobile} />}
                <h1 className={TOP_BAR_TITLE_CLASS} title={title}>{title}</h1>
                {!mobile && (
                    // Also the spacer that keeps the actions at the right end. Never narrower than its
                    // widest control, which would spill over the actions
                    <div className="flex min-w-min flex-1 flex-wrap items-center gap-2">
                        {search}
                        {toolbar}
                    </div>
                )}
                {barSecondary.filter(action => !inMenu.includes(action)).map(action => (
                    <Button
                        key={action.label}
                        {...actionKeys(action.label)}
                        variant="ghost"
                        size="sm"
                        className={cn('shrink-0 text-muted-foreground', action.destructive && 'hover:text-destructive')}
                        onClick={action.onClick}
                        disabled={action.disabled}
                    >
                        <action.icon className="h-3.5 w-3.5" />
                        {action.label}
                    </Button>
                ))}
                {barPrimary && (
                    <Button
                        {...actionKeys(barPrimary.label)}
                        size={mobile ? 'icon' : 'sm'}
                        className="shrink-0"
                        onClick={barPrimary.onClick}
                        disabled={barPrimary.disabled}
                        aria-label={mobile ? barPrimary.label : undefined}
                    >
                        <barPrimary.icon className="h-4 w-4" />
                        {!mobile && barPrimary.label}
                    </Button>
                )}
                {inMenu.length > 0 && (
                    <ActionMenu {...actionKeys(...inMenu.map(a => a.label))} name="More actions" actions={inMenu} className="shrink-0" />
                )}
            </TopBarSlotPortal>

            {mobile && (search || toolbar) && (
                <div data-testid="page-toolbar" className="flex shrink-0 flex-col gap-2 border-b border-border bg-background py-2">
                    {/* Full width: the fields' own max widths are for the top bar */}
                    {search && <div className="flex gap-2 px-3 *:min-w-0 *:max-w-none *:flex-1">{search}</div>}
                    {toolbar && (
                        <div data-scroll-x className="flex items-center gap-2 overflow-x-auto px-3 *:shrink-0">
                            {toolbar}
                        </div>
                    )}
                </div>
            )}

            <PageWidth value={maxWidth}>
                <div ref={bodyRef} data-testid="page-body" data-dropdown-scroller className={cn('min-h-0 flex-1 overflow-auto', bodyClassName)}>
                    {maxWidth === 'full' || ownScroller ? children : <PageColumn>{children}</PageColumn>}
                </div>
            </PageWidth>
            {footerActions.length > 0 && (
                // Above the on-screen keyboard, which covers the safe area too
                <div
                    data-testid="page-footer"
                    className="mb-[max(0px,calc(var(--keyboard-inset,0px)-env(safe-area-inset-bottom)))] flex shrink-0 gap-2 border-t border-border bg-background px-4 py-2"
                >
                    {footerActions.map(action => (
                        <Button
                            key={action.label}
                            {...actionKeys(action.label)}
                            variant={action === primaryAction ? 'default' : 'outline'}
                            className="flex-1"
                            onClick={action.onClick}
                            disabled={action.disabled}
                        >
                            <action.icon className="h-4 w-4" />
                            {action.label}
                        </Button>
                    ))}
                </div>
            )}
            {overlays}
        </div>
    );
}
