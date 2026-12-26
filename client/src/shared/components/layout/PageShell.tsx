import { useRef, type ReactNode, type Ref } from 'react';
import { Link } from '@tanstack/react-router';
import { ArrowLeft, MoreHorizontal, type LucideIcon } from 'lucide-react';
import { cn } from '@/shared/lib/cn';
import { actionKeys } from '@/shared/lib/returnFocus';
import { useBreakpoint } from '@/shared/lib/breakpoint';
import { Button } from '@/shared/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/shared/ui/dropdown-menu';
import { TopBarSlotPortal } from './TopBarSlot';
import { TOP_BAR_TITLE_CLASS } from './topBarStyles';

/** A page action: the primary action, or one of the secondary actions. */
export interface PageAction {
    /** The visible label, and the accessible name where only the icon shows. */
    label: string;
    icon: LucideIcon;
    onClick: () => void;
    disabled?: boolean;
    /** Styled as destructive (Delete). */
    destructive?: boolean;
    /** On phones, in a footer that stays visible instead of the top bar or its "⋯" menu
     *  (the story editor's Save and Discard). */
    footer?: boolean;
}

/** The page body's width on wide screens: 720 px, ~1400 px, or the whole width. */
export type PageMaxWidth = 'reading' | 'content' | 'full';

const MAX_WIDTH_CLASS: Record<Exclude<PageMaxWidth, 'full'>, string> = {
    reading: 'max-w-[720px]',
    content: 'max-w-[1400px]',
};

interface PageShellProps {
    /** The top bar title: the page's one h1. */
    title: string;
    /** A link back to the parent page, before the title (Story → Stories, Person → People). */
    back?: { label: string; to: '/stories' | '/people' };
    /** One button, always visible; icon-only on phones. */
    primaryAction?: PageAction;
    /** Next to the primary action from md up; in a "⋯" menu on phones. */
    secondaryActions?: PageAction[];
    /** The page's search field (or person pickers). In the top bar from md up; on phones full width in
     *  the toolbar row, sharing it when there are two. */
    search?: ReactNode;
    /** Filters, sorts, mode switches, summaries. In the top bar from md up (wrapping); a chip
     *  row that scrolls sideways inside itself on phones. */
    toolbar?: ReactNode;
    /** The body's width on wide screens. Default 'full'. */
    maxWidth?: PageMaxWidth;
    /** Applied to the body region, which scrolls by default ("flex-1 overflow-auto"). */
    bodyClassName?: string;
    /** Forwarded to the body div — e.g. when a virtualizer needs the scroll container. */
    bodyRef?: Ref<HTMLDivElement>;
    children: ReactNode;
    /** Modal layer — dialogs, lightboxes, etc. Rendered as siblings after the body. */
    overlays?: ReactNode;
}

/**
 * Every page's frame (SPECIFICATION.md §6.2.2 Page anatomy). It owns the page's part of the
 * top bar (back link, title, toolbar, primary and secondary actions), the phone's toolbar row
 * below it, the body at its max width, the phone's footer for actions that must stay in view,
 * and an overlay layer for modals.
 */
export function PageShell({
    title, back, primaryAction, secondaryActions = [], search, toolbar, maxWidth = 'full',
    bodyClassName, bodyRef, children, overlays,
}: PageShellProps) {
    const mobile = useBreakpoint() === 'mobile';
    // On phones some actions are in the footer; the rest stay in the top bar and its menu
    const barPrimary = mobile && primaryAction?.footer ? undefined : primaryAction;
    const barSecondary = mobile ? secondaryActions.filter(action => !action.footer) : secondaryActions;
    const footerActions = mobile ? [...secondaryActions, ...(primaryAction ? [primaryAction] : [])].filter(action => action.footer) : [];
    // A menu item's action runs once the menu has closed and given focus back to its button, so
    // a dialog the action opens returns focus there when it closes
    const pendingMenuAction = useRef<(() => void) | null>(null);

    return (
        <div className="flex h-full min-h-0 flex-col overflow-clip">
            <TopBarSlotPortal>
                {back && (
                    <Link
                        to={back.to}
                        aria-label={`Back to ${back.label}`}
                        className="-ml-1 inline-flex h-9 min-w-9 shrink-0 items-center justify-center gap-1 rounded-md px-1.5 text-sm text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                    >
                        <ArrowLeft className="h-4 w-4" />
                        {!mobile && back.label}
                    </Link>
                )}
                <h1 className={TOP_BAR_TITLE_CLASS} title={title}>{title}</h1>
                {!mobile && (
                    // Also the spacer that keeps the actions at the right end. Never narrower than its
                    // widest control, which would spill over the actions
                    <div className="flex min-w-min flex-1 flex-wrap items-center gap-2">
                        {search}
                        {toolbar}
                    </div>
                )}
                {!mobile && barSecondary.map(action => (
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
                {mobile && barSecondary.length > 0 && (
                    <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                            <Button {...actionKeys(...barSecondary.map(a => a.label))} variant="ghost" size="icon" className="shrink-0" aria-label="More actions">
                                <MoreHorizontal className="h-5 w-5" />
                            </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent
                            align="end"
                            onCloseAutoFocus={() => {
                                const run = pendingMenuAction.current;
                                pendingMenuAction.current = null;
                                run?.();
                            }}
                        >
                            {barSecondary.map(action => (
                                <DropdownMenuItem
                                    key={action.label}
                                    variant={action.destructive ? 'destructive' : 'default'}
                                    onSelect={() => { pendingMenuAction.current = action.onClick; }}
                                    disabled={action.disabled}
                                >
                                    <action.icon />
                                    {action.label}
                                </DropdownMenuItem>
                            ))}
                        </DropdownMenuContent>
                    </DropdownMenu>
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

            <div ref={bodyRef} data-testid="page-body" className={cn('min-h-0 flex-1 overflow-auto', bodyClassName)}>
                {maxWidth === 'full' ? children : (
                    <div data-testid="page-body-column" className={cn('mx-auto w-full', MAX_WIDTH_CLASS[maxWidth])}>
                        {children}
                    </div>
                )}
            </div>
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
