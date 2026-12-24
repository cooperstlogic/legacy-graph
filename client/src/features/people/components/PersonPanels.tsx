import { useEffect, useLayoutEffect, useRef, useState, type ComponentProps, type ReactNode, type RefObject } from 'react';
import { flushSync } from 'react-dom';
import {
    BookOpen, ChevronsLeftRight, ChevronsRightLeft, Code, History, Image,
    PanelLeftClose, PanelLeftOpen, PanelRightClose, PanelRightOpen, type LucideIcon,
} from 'lucide-react';
import { useGroupRef } from 'react-resizable-panels';
import type { Breakpoint } from '@/shared/lib/breakpoint';
import { cn } from '@/shared/lib/cn';
import { useUIStore } from '@/shared/store/uiStore';
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from '@/shared/ui/resizable';
import { Sheet, SheetContent, SheetTitle } from '@/shared/ui/sheet';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/shared/ui/tabs';
import {
    COLLAPSED_PANEL_PX, DEFAULT_PANEL_SIZES, MIN_PANEL_SIZES, PERSON_PANELS, applyLayout, canCollapse, collapsedInLayout,
    layoutFor, togglePanel, type PanelLayout, type PersonPanel,
} from '../personPanels';
import { OverlaySlot } from './OverlaySlot';

// The person page's panels by width (SPECIFICATION.md §6.5.1).

export type ContextTab = 'assets' | 'notebook' | 'gedcom' | 'history';

/** What is open below the desktop width. One state for tablets and phones, so turning a phone
 *  (wide enough to count as a tablet) keeps the pane that was open. */
export interface PersonView {
    /** The phone's tab while no context tab is open. */
    main: 'profile' | 'timeline';
    /** The tablet's drawer is open; on phones, one of the context tabs is. */
    contextOpen: boolean;
    contextTab: ContextTab;
}

export const INITIAL_PERSON_VIEW: PersonView = { main: 'profile', contextOpen: false, contextTab: 'assets' };

type SetView = (update: (view: PersonView) => PersonView) => void;

/** The Context Panel's contents. Guests get no GEDCOM or history. */
interface ContextPanes {
    assets: ReactNode;
    notebook: ReactNode;
    gedcom?: ReactNode;
    history?: ReactNode;
}

interface PersonPanelsProps extends ContextPanes {
    breakpoint: Breakpoint;
    view: PersonView;
    onViewChange: SetView;
    /** The tablet's button that opens the drawer, which gets focus back when it closes. */
    contextButtonRef: RefObject<HTMLButtonElement | null>;
    /** Both fill a flex column and scroll by themselves. */
    identity: ReactNode;
    timeline: ReactNode;
    /** Holds the asset lightbox, which is not a Radix dialog. The drawer is modal, so nothing
     *  outside it can be used while it is open: it takes the host in (see OverlaySlot). */
    lightboxHost: HTMLElement;
    lightboxOpen: boolean;
    /** One of the page's dialogs is open. */
    dialogOpen: boolean;
}

export function PersonPanels(props: PersonPanelsProps) {
    const { breakpoint, onViewChange } = props;
    // The desktop shows the context all the time: don't come back from it to an open drawer
    useEffect(() => {
        if (breakpoint === 'desktop') onViewChange(v => ({ ...v, contextOpen: false }));
    }, [breakpoint, onViewChange]);

    if (breakpoint === 'mobile') return <PhoneTabs {...props} />;
    if (breakpoint === 'tablet') return <TabletColumns {...props} />;
    return <DesktopColumns {...props} />;
}

// ── Tabs ─────────────────────────────────────────────────────────────────────

/** A tab list that scrolls sideways inside itself when it is wider than its panel. */
function ScrollingTabsList({ className, ...props }: ComponentProps<typeof TabsList>) {
    return (
        <TabsList
            data-scroll-x=""
            className={cn('w-full min-w-0 shrink-0 justify-start overflow-x-auto overflow-y-hidden rounded-none bg-transparent px-2 pt-1', className)}
            {...props}
        />
    );
}

function PanelTab({ value, icon: Icon, children }: { value: string; icon?: LucideIcon; children: ReactNode }) {
    return (
        // The base trigger's underline hangs below the list, which would make it scroll vertically
        <TabsTrigger value={value} className="shrink-0 gap-1.5 text-xs after:hidden">
            {Icon && <Icon className="h-3.5 w-3.5" />} {children}
        </TabsTrigger>
    );
}

const PANE_CLASS = 'mt-0 min-h-0 flex-1 overflow-y-auto p-4';

/** The Context Panel's tabs, in the desktop column and the tablet's drawer. */
function ContextTabs({ view, onViewChange, assets, notebook, gedcom, history, trailing, listClassName }: ContextPanes & {
    view: PersonView;
    onViewChange: SetView;
    /** After the tab list, in its row. */
    trailing?: ReactNode;
    listClassName?: string;
}) {
    return (
        <Tabs
            value={view.contextTab}
            onValueChange={(tab) => onViewChange(v => ({ ...v, contextTab: tab as ContextTab }))}
            className="flex h-full min-h-0 flex-col"
        >
            <div className={cn('flex shrink-0 items-center border-b border-border', listClassName)}>
                <ScrollingTabsList className="flex-1">
                    <PanelTab value="assets" icon={Image}>Assets</PanelTab>
                    <PanelTab value="notebook" icon={BookOpen}>Notebook</PanelTab>
                    {gedcom && <PanelTab value="gedcom" icon={Code}>GEDCOM</PanelTab>}
                    {history && <PanelTab value="history" icon={History}>History</PanelTab>}
                </ScrollingTabsList>
                {trailing}
            </div>
            <TabsContent value="assets" className={PANE_CLASS}>{assets}</TabsContent>
            <TabsContent value="notebook" className={PANE_CLASS}>{notebook}</TabsContent>
            {gedcom && <TabsContent value="gedcom" className={PANE_CLASS}>{gedcom}</TabsContent>}
            {history && <TabsContent value="history" className={PANE_CLASS}>{history}</TabsContent>}
        </Tabs>
    );
}

// ── Phone: one column with tabs ──────────────────────────────────────────────

type PhoneTab = 'profile' | 'timeline' | 'assets' | 'notebook' | 'more';

function phoneTab({ main, contextOpen, contextTab }: PersonView): PhoneTab {
    if (!contextOpen) return main;
    return contextTab === 'gedcom' || contextTab === 'history' ? 'more' : contextTab;
}

function openPhoneTab(view: PersonView, tab: PhoneTab): PersonView {
    if (tab === 'profile' || tab === 'timeline') return { ...view, main: tab, contextOpen: false };
    if (tab !== 'more') return { ...view, contextOpen: true, contextTab: tab };
    return { ...view, contextOpen: true, contextTab: view.contextTab === 'history' ? 'history' : 'gedcom' };
}

function PhoneTabs({ view, onViewChange, identity, timeline, assets, notebook, gedcom, history }: PersonPanelsProps) {
    return (
        <Tabs
            value={phoneTab(view)}
            onValueChange={(tab) => onViewChange(v => openPhoneTab(v, tab as PhoneTab))}
            className="flex h-full min-h-0 flex-col gap-0"
        >
            <ScrollingTabsList className="border-b border-border group-data-[orientation=horizontal]/tabs:h-11">
                <PanelTab value="profile">Profile</PanelTab>
                <PanelTab value="timeline">Timeline</PanelTab>
                <PanelTab value="assets">Media</PanelTab>
                <PanelTab value="notebook">Notebook</PanelTab>
                {gedcom && <PanelTab value="more">More</PanelTab>}
            </ScrollingTabsList>
            <TabsContent value="profile" className="mt-0 flex min-h-0 flex-1 flex-col">{identity}</TabsContent>
            <TabsContent value="timeline" className="mt-0 flex min-h-0 flex-1 flex-col">{timeline}</TabsContent>
            <TabsContent value="assets" className={PANE_CLASS}>{assets}</TabsContent>
            <TabsContent value="notebook" className={PANE_CLASS}>{notebook}</TabsContent>
            {gedcom && (
                <TabsContent value="more" className="mt-0 min-h-0 flex-1">
                    <Tabs
                        value={view.contextTab === 'history' ? 'history' : 'gedcom'}
                        onValueChange={(tab) => onViewChange(v => ({ ...v, contextTab: tab as ContextTab }))}
                        className="flex h-full min-h-0 flex-col gap-0"
                    >
                        <ScrollingTabsList className="border-b border-border">
                            <PanelTab value="gedcom" icon={Code}>GEDCOM</PanelTab>
                            <PanelTab value="history" icon={History}>History</PanelTab>
                        </ScrollingTabsList>
                        <TabsContent value="gedcom" className={PANE_CLASS}>{gedcom}</TabsContent>
                        <TabsContent value="history" className={PANE_CLASS}>{history}</TabsContent>
                    </Tabs>
                </TabsContent>
            )}
        </Tabs>
    );
}

// ── Tablet: two columns and a Context drawer ─────────────────────────────────

function TabletColumns(props: PersonPanelsProps) {
    const { view, onViewChange, contextButtonRef, identity, timeline, lightboxHost, lightboxOpen, dialogOpen } = props;
    // Where the drawer was opened: if the page has changed since, focus is left to the new one
    const openedAt = useRef<string | null>(null);
    useEffect(() => {
        if (view.contextOpen) openedAt.current = window.location.pathname;
    }, [view.contextOpen]);
    // A phone turned while a dialog is open: the drawer would open over it, so it waits
    const [waiting, setWaiting] = useState(dialogOpen);
    if (waiting && !dialogOpen) setWaiting(false);

    return (
        <div className="flex h-full min-h-0">
            <section aria-label="Profile" className="flex w-[36%] min-w-60 max-w-80 shrink-0 flex-col border-r border-border">
                {identity}
            </section>
            <section aria-label="Timeline" className="flex min-w-0 flex-1 flex-col">
                <ColumnHeader title="Timeline" />
                {timeline}
            </section>
            <Sheet open={view.contextOpen && !waiting} onOpenChange={(open) => onViewChange(v => ({ ...v, contextOpen: open }))}>
                <SheetContent
                    side="right"
                    className="w-[28rem] max-w-[85vw]"
                    aria-describedby={undefined}
                    // Escape closes what is on top: the lightbox handles its own
                    onEscapeKeyDown={(event) => { if (lightboxOpen) event.preventDefault(); }}
                    // The lightbox is outside the drawer for React, so Radix takes it for the page.
                    // A tap that closed it has a target that is gone by now.
                    onInteractOutside={(event) => {
                        const target = event.target as Node;
                        const pressed = event.detail.originalEvent.target as Node | null;
                        if ([target, pressed].some(n => n && (lightboxHost.contains(n) || !n.isConnected))) event.preventDefault();
                    }}
                    onCloseAutoFocus={(event) => {
                        event.preventDefault();
                        if (openedAt.current === window.location.pathname) contextButtonRef.current?.focus({ preventScroll: true });
                    }}
                >
                    <SheetTitle className="sr-only">Context</SheetTitle>
                    {/* Room for the close button at the row's end */}
                    <ContextTabs {...props} listClassName="h-12 pr-12" />
                    <OverlaySlot host={lightboxHost} />
                </SheetContent>
            </Sheet>
        </div>
    );
}

function ColumnHeader({ title, action }: { title: string; action?: ReactNode }) {
    return (
        <div className="flex h-11 shrink-0 items-center justify-between border-b border-border pl-4 pr-2">
            <h2 className="text-sm font-semibold">{title}</h2>
            {action}
        </div>
    );
}

// ── Desktop: three resizable, collapsible columns ────────────────────────────

const COLUMNS: Record<PersonPanel, { title: string; collapse: LucideIcon; expand: LucideIcon }> = {
    identity: { title: 'Profile', collapse: PanelLeftClose, expand: PanelLeftOpen },
    timeline: { title: 'Timeline', collapse: ChevronsRightLeft, expand: ChevronsLeftRight },
    context: { title: 'Context', collapse: PanelRightClose, expand: PanelRightOpen },
};

/** Hidden with its column while collapsed; the strip's Expand button takes over. */
function CollapseButton({ panel, disabled, onToggle }: { panel: PersonPanel; disabled: boolean; onToggle: (panel: PersonPanel) => void }) {
    const { title, collapse: Icon } = COLUMNS[panel];
    return (
        <button
            id={`person-panel-collapse-${panel}`}
            type="button"
            onClick={() => onToggle(panel)}
            disabled={disabled}
            aria-label={`Collapse ${title}`}
            title={`Collapse ${title}`}
            className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:pointer-events-none disabled:opacity-40"
        >
            <Icon className="h-4 w-4" />
        </button>
    );
}

/** A column's contents, or its strip while it is collapsed. */
function ColumnBody({ panel, collapsed, onToggle, children }: {
    panel: PersonPanel;
    collapsed: boolean;
    onToggle: (panel: PersonPanel) => void;
    children: ReactNode;
}) {
    const { title, expand: Icon } = COLUMNS[panel];
    // While collapsed, the contents keep the width they had: laid out again in the strip (or
    // not at all), they would change height and lose their scroll position
    const section = useRef<HTMLElement>(null);
    const [openWidth, setOpenWidth] = useState<number>();
    useLayoutEffect(() => {
        if (collapsed || !section.current) return;
        const observer = new ResizeObserver(([entry]) => {
            const width = entry.contentRect.width;
            // The strip's width shows up here for a moment while a drag collapses the column
            if (width > COLLAPSED_PANEL_PX) setOpenWidth(width);
        });
        observer.observe(section.current);
        return () => observer.disconnect();
    }, [collapsed]);

    return (
        <div className="relative h-full overflow-clip">
            {collapsed && (
                <button
                    id={`person-panel-expand-${panel}`}
                    type="button"
                    onClick={() => onToggle(panel)}
                    aria-label={`Expand ${title}`}
                    title={`Expand ${title}`}
                    className="flex h-full w-full flex-col items-center gap-3 pt-3.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring focus-visible:outline-hidden"
                >
                    <Icon className="h-4 w-4 shrink-0" />
                    <span className="text-xs font-semibold [writing-mode:vertical-rl]">{title}</span>
                </button>
            )}
            {/* Kept while collapsed, with its scroll position and any open editor */}
            <section
                ref={section}
                aria-label={title}
                inert={collapsed}
                className={cn('flex h-full min-h-0 flex-col', collapsed && 'invisible absolute top-0 left-0')}
                style={collapsed ? { width: openWidth ?? '20rem' } : undefined}
            >
                {children}
            </section>
        </div>
    );
}

const panelSizing = (panel: PersonPanel) => ({
    id: panel,
    defaultSize: `${DEFAULT_PANEL_SIZES[panel]}%`,
    minSize: `${MIN_PANEL_SIZES[panel]}%`,
    collapsible: true,
    collapsedSize: COLLAPSED_PANEL_PX,
    style: { overflow: 'clip' },
});

function DesktopColumns(props: PersonPanelsProps) {
    const { identity, timeline } = props;
    const panels = useUIStore(s => s.personPanels);
    const setPanels = useUIStore(s => s.setPersonPanels);
    const group = useGroupRef();

    const toggle = (panel: PersonPanel) => {
        const next = togglePanel(panels, panel);
        if (next === panels) return;
        flushSync(() => setPanels(next));
        group.current?.setLayout(layoutFor(next));
        // The button that did it is hidden now: focus moves to the one that undoes it
        document.getElementById(`person-panel-${next.collapsed[panel] ? 'expand' : 'collapse'}-${panel}`)?.focus();
    };
    const collapseButton = (panel: PersonPanel) => (
        <CollapseButton panel={panel} disabled={!canCollapse(panels, panel)} onToggle={toggle} />
    );

    return (
        <ResizablePanelGroup
            orientation="horizontal"
            className="h-full"
            groupRef={group}
            defaultLayout={layoutFor(panels)}
            // While dragging, a column past its minimum turns into its strip and back
            onLayoutChange={(layout) => {
                const current = useUIStore.getState().personPanels;
                const collapsed = collapsedInLayout(layout as PanelLayout);
                if (PERSON_PANELS.some(p => collapsed[p] !== current.collapsed[p])) setPanels({ ...current, collapsed });
            }}
            onLayoutChanged={(layout, { isUserInteraction }) => {
                if (isUserInteraction) setPanels(applyLayout(useUIStore.getState().personPanels, layout as PanelLayout));
            }}
        >
            <ResizablePanel {...panelSizing('identity')}>
                <ColumnBody panel="identity" collapsed={panels.collapsed.identity} onToggle={toggle}>
                    <ColumnHeader title="Profile" action={collapseButton('identity')} />
                    {identity}
                </ColumnBody>
            </ResizablePanel>
            <ResizableHandle withHandle aria-label="Resize Profile" />
            <ResizablePanel {...panelSizing('timeline')}>
                <ColumnBody panel="timeline" collapsed={panels.collapsed.timeline} onToggle={toggle}>
                    <ColumnHeader title="Timeline" action={collapseButton('timeline')} />
                    {timeline}
                </ColumnBody>
            </ResizablePanel>
            <ResizableHandle withHandle aria-label="Resize Context" />
            <ResizablePanel {...panelSizing('context')}>
                <ColumnBody panel="context" collapsed={panels.collapsed.context} onToggle={toggle}>
                    <ContextTabs {...props} listClassName="h-11 pr-2" trailing={collapseButton('context')} />
                </ColumnBody>
            </ResizablePanel>
        </ResizablePanelGroup>
    );
}
