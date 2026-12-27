import React from 'react';
import { useNavigate } from '@tanstack/react-router';
import ForceGraph2D from 'react-force-graph-2d';
import type { ForceGraphMethods, NodeObject, LinkObject } from 'react-force-graph-2d';
import { forceCollide } from 'd3-force-3d';
import { useRef, useEffect, useCallback, useState, useMemo } from 'react';
import { useGraphData } from '@/shared/api/hooks';
import type { GraphNodeData } from '@/shared/api/hooks';
import { PersonHoverCard } from '@/shared/components/PersonHoverCard';
import { PersonPreviewCard, lifeLine, resolveSpouseLabel } from '@/shared/components/PersonPreviewCard';
import { Skeleton } from '@/shared/ui/skeleton';
import { GitBranch, RefreshCw, Scan, Maximize2, Minimize2, Network, Search, X, CircleDot } from 'lucide-react';
import { useUIStore } from '@/shared/store/uiStore';
import { sexColor } from '@/shared/lib/sexColors';
import { PageShell } from '@/shared/components/layout/PageShell';
import { useBreakpoint } from '@/shared/lib/breakpoint';
import { cn } from '@/shared/lib/cn';
import { FocalPersonPicker, type FocalPickerNode } from '@/shared/components/FocalPersonPicker';
import { whenMoved } from '@/shared/components/Suggestions';
import FanChartPanel from '@/features/dashboard/FanChartPanel';
import type { FanChartPanelHandle } from '@/features/dashboard/FanChartPanel';
import PedigreePanel from '@/features/dashboard/PedigreePanel';
import type { PedigreePanelHandle } from '@/features/dashboard/PedigreePanel';
import { useDashboardState } from '../useDashboardState';
import { COMPACT_WIDTH } from '../panZoom';
import type { SimNode, SimLink } from './types';
import {
    NODE_R,
    PIXELS_PER_YEAR,
    SPOUSE_LINK_DIST,
    PARENT_CHILD_LINK_DIST,
    ZOOM_CENTURY_MAX,
    ZOOM_DECADE_MAX,
    yearToX,
} from './constants';
import {
    computeEffectiveBirthYears,
    computeGenerationLevels,
    computeFamilyClusterY,
    makeCenteringYForce,
    nearestPerson,
} from './layout';
import { useFocalStore } from '@/shared/store/focalStore';
import { FOCAL_ZOOM, type ForceZoom } from '../dashboardState';
import { GraphLegend } from './GraphLegend';

/** The same view after the middle of the tree's years has changed. */
function shiftedZoom(zoom: ForceZoom | null, midYear: number | undefined): ForceZoom | null {
    if (!zoom || zoom.midYear === undefined || midYear === undefined) return zoom;
    return { ...zoom, cx: zoom.cx + yearToX(zoom.midYear, midYear), midYear };
}

/** How far a pointer may move between pressing and letting go of a person to be a click (px). */
const CLICK_DISTANCE = 8;

export function FamilyGraphPanel() {
    const [dsState, updateDs] = useDashboardState();

    const { data: graphData, isLoading, isError, refetch } = useGraphData();
    const navigate = useNavigate();
    const theme = useUIStore((s) => s.theme);

    const fgRef = useRef<ForceGraphMethods | null>(null);
    const fanRef = useRef<FanChartPanelHandle | null>(null);
    const pedigreeRef = useRef<PedigreePanelHandle | null>(null);
    const containerRef = useRef<HTMLDivElement>(null);
    const panelRef = useRef<HTMLDivElement>(null);
    const [dims, setDims] = useState({ width: 800, height: 600 });
    const [isFullscreen, setIsFullscreen] = useState(false);
    // The pointer in use, not the device's main one: a laptop can have a touch screen, a tablet a mouse.
    // Only a mouse gets the hover card and drags people; a finger and a pen move the graph.
    const [byMouse, setByMouse] = useState(true);

    // ── Search state ───────────────────────────────────────────────────────
    const [searchQuery, setSearchQuery] = useState('');
    const [searchFocused, setSearchFocused] = useState(false);
    const [searchActiveIndex, setSearchActiveIndex] = useState(-1);
    const searchRef = useRef<HTMLDivElement>(null);

    // ── Hover state ────────────────────────────────────────────────────────
    const [hoveredNodeId, setHoveredNodeId] = useState<string | null>(null);
    const hoveredNodeIdRef = useRef<string | null>(null);
    const [tooltipPos, setTooltipPos] = useState({ x: 0, y: 0 });

    // ── Click preview state ────────────────────────────────────────────────
    const [clickedNode, setClickedNode] = useState<SimNode | null>(null);
    const [clickedNodeScreenPos, setClickedNodeScreenPos] = useState<{ x: number; y: number } | null>(null);

    const clickedNodeRef = useRef(clickedNode);
    useEffect(() => { clickedNodeRef.current = clickedNode; }, [clickedNode]);

    // ── Position + zoom persistence (read initial values from dsState) ────
    // Capture mount-time snapshot so zoom restore / guard comparisons are stable
    const [initialState] = useState(() => ({
        positions: dsState.positions,
        zoom: dsState.zoom,
        rootPersonId: dsState.rootPersonId,
        openOnFocal: dsState.openOnFocal ?? false,
    }));
    const savedPositionsRef = useRef<Record<string, { x: number; y: number }>>(
        initialState.positions
    );
    const zoomStateRef = useRef<ForceZoom | null>(
        initialState.zoom
    );
    const zoomRestoredRef = useRef(false);
    const zoomSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    // Hide the force graph canvas until the saved zoom/pan is applied, preventing the
    // default-position flash before the restore setTimeout fires.
    const [forceGraphReady, setForceGraphReady] = useState(!initialState.zoom && !initialState.openOnFocal);
    const dimsRef = useRef(dims);

    // ── Root person state ──────────────────────────────────────────────────
    const [rootPersonId, setRootPersonId] = useState<string | null>(initialState.rootPersonId);
    const rootPersonIdRef = useRef<string | null>(initialState.rootPersonId);
    // Set to true when root changes or reset fires; forces useEffect re-layouts
    const shouldReheatRef = useRef(false);
    // Tracks whether simulation is actively running (reheated and not yet stopped)
    const isSimulatingRef = useRef(false);
    // When set, onEngineStop will center the view on this node ID once simulation settles
    const pendingFocalCenterRef = useRef<string | null>(null);
    // The person the camera was sent to, until the user moves the graph: it stays with them when
    // the people are loaded anew at other places (a birth year was corrected)
    const showingRef = useRef<string | null>(initialState.openOnFocal ? initialState.rootPersonId : null);
    // Everyone has a place: the first layout has settled, and so has that of people added since
    const settledRef = useRef(false);
    /** The user moves the graph: the camera is theirs, also when the layout settles later. */
    const leaveCameraToUser = useCallback(() => {
        showingRef.current = null;
        pendingFocalCenterRef.current = null;
    }, []);

    // ── saveForceState — persist force-graph state via updateDs ────────────
    const saveForceState = useCallback((overrideRootId?: string | null) => {
        const gd = stableGraphDataRef.current;
        if (!gd) return;
        const positions: Record<string, { x: number; y: number }> = {};
        for (const n of gd.nodes as SimNode[]) {
            if (typeof n.x === 'number' && typeof n.y === 'number')
                positions[n.id as string] = { x: n.x, y: n.y };
        }
        savedPositionsRef.current = positions;
        const rootId = overrideRootId !== undefined ? overrideRootId : rootPersonIdRef.current;
        updateDs({ positions, zoom: zoomStateRef.current, rootPersonId: rootId });
    }, [updateDs]);

    // ── Year bounds ref (set by stableGraphData useMemo) ───────────────────
    const yearBoundsRef = useRef<{ minYear: number; maxYear: number; midYear: number } | null>(null);

    // ── Current zoom level for draw callbacks ──────────────────────────────
    const zoomLevelRef = useRef<number>(initialState.zoom?.k ?? 1);

    // ── Stable graph data with positions + effectiveBirthYear + fixed X ───
    const effectiveYears = useMemo(
        () => (graphData ? computeEffectiveBirthYears(graphData.nodes, graphData.links) : null),
        [graphData],
    );

    // Year bounds for X positioning (null when no node has a birth year)
    const yearBounds = useMemo(() => {
        const years = [...(effectiveYears?.values() ?? [])];
        if (years.length === 0) return null;
        const minYear = Math.min(...years);
        const maxYear = Math.max(...years);
        return { minYear, maxYear, midYear: (minYear + maxYear) / 2 };
    }, [effectiveYears]);

    const stableGraphData = useMemo(() => {
        if (!graphData || !effectiveYears) return null;
        // Deliberately read, not a dependency: saved positions change on every
        // drag, and rebuilding nodes then would restart the layout. They are
        // only needed to seed nodes when the graph data itself changes.
        const pos = savedPositionsRef.current;
        const midYear = yearBounds?.midYear ?? 1900;

        return {
            // eslint-disable-next-line react-hooks/refs -- see `pos` above
            nodes: graphData.nodes.map((n) => {
                const saved = pos[n.id];
                const effectiveBirthYear = effectiveYears.get(n.id) ?? null;
                const fixedX = yearToX(effectiveBirthYear ?? midYear, midYear);
                if (saved) {
                    return { ...n, effectiveBirthYear, x: fixedX, y: saved.y, fx: fixedX, fy: saved.y };
                }
                return { ...n, effectiveBirthYear, x: fixedX, fx: fixedX };
            }),
            links: graphData.links.map((l) => {
                const s = typeof l.source === 'object' ? (l.source as { id: string }).id : l.source;
                const t = typeof l.target === 'object' ? (l.target as { id: string }).id : l.target;
                if (l.type === 'parent_child') {
                    return {
                        ...l,
                        source: t, // Swap source to be parent
                        target: s, // Swap target to be child
                    };
                }
                return {
                    ...l,
                    source: s,
                    target: t,
                };
            }),
        };
    }, [graphData, effectiveYears, yearBounds]);

    // Latest values for stable callbacks and D3 effects. Declared before the
    // effects that read them, so they are current by the time those run.
    const stableGraphDataRef = useRef(stableGraphData);
    useEffect(() => {
        stableGraphDataRef.current = stableGraphData;
        // Keep the last known bounds when the new data has no birth years
        if (yearBounds) yearBoundsRef.current = yearBounds;
        dimsRef.current = dims;
    }, [stableGraphData, yearBounds, dims]);

    const graphNodeMap = useMemo(
        () => new Map((stableGraphData?.nodes ?? []).map(n => [String(n.id), n as GraphNodeData])),
        [stableGraphData],
    );

    const genLevels = useMemo<Map<string, number> | null>(() => {
        if (!rootPersonId || !stableGraphData) return null;
        return computeGenerationLevels(
            stableGraphData.nodes as Array<{ id: string }>,
            stableGraphData.links as Array<{ source: string | object; target: string | object; type: string }>,
            rootPersonId
        );
    }, [rootPersonId, stableGraphData]);

    const handleEngineStop = useCallback(() => {
        isSimulatingRef.current = false;
        const gd = stableGraphDataRef.current;
        if (!gd) return;
        settledRef.current = true;

        // Center on pending focal node now that positions have settled
        const pendingId = pendingFocalCenterRef.current;
        if (pendingId && fgRef.current) {
            pendingFocalCenterRef.current = null;
            const node = (gd.nodes as SimNode[]).find(n => n.id === pendingId);
            if (node && typeof node.x === 'number' && typeof node.y === 'number') {
                fgRef.current.centerAt(node.x, node.y, 600);
                fgRef.current.zoom(FOCAL_ZOOM, 600);
            }
        }

        saveForceState();
    }, [saveForceState]);

    // ── Responsive sizing ──────────────────────────────────────────────────
    useEffect(() => {
        if (!containerRef.current) return;
        const ro = new ResizeObserver((entries) => {
            const e = entries[0];
            if (e) setDims({ width: Math.max(1, e.contentRect.width), height: Math.max(1, e.contentRect.height) });
        });
        ro.observe(containerRef.current);
        return () => ro.disconnect();
    }, []);

    // ── D3 forces ──────────────────────────────────────────────────────────
    useEffect(() => {
        if (!fgRef.current || !stableGraphData?.nodes.length) return;
        const fg = fgRef.current;
        const bounds = yearBoundsRef.current ?? { midYear: 1900, minYear: 1800, maxYear: 2000 };

        type FgWithD3Setter = ForceGraphMethods & {
            d3Force(name: string, force: object | null): void;
        };
        const fgAny = fg as unknown as FgWithD3Setter;

        // 1. Kill chaotic 2D forces — in a 1D-constrained layout they cause permanent tangles
        fg.d3Force('charge')?.strength?.(-5); // Very weak residual repulsion

        // Remove legacy forces
        fgAny.d3Force('xGravity', null);
        fgAny.d3Force('yGravity', null);
        fgAny.d3Force('hierarchy', null);
        fgAny.d3Force('generationY', null);
        fgAny.d3Force('centerY', null);

        // 2. Strict Y-collision to prevent node overlap without chaos
        fgAny.d3Force('collide', forceCollide(NODE_R * 8).iterations(5));

        // 3. Semantic link forces: spouses close together, generations spread
        // Configure the existing link force (don't create a new one — react-force-graph manages node refs)
        const existingLink = fg.d3Force('link');
        if (existingLink) {
            existingLink.distance?.((link: SimLink) => link.type === 'spouse' ? SPOUSE_LINK_DIST : PARENT_CHILD_LINK_DIST);
            existingLink.strength?.((link: SimLink) => link.type === 'spouse' ? 0.9 : 0.2);
        }

        // 4. Global centering force (keeps everything on screen without distortion)
        fgAny.d3Force('lineageY', makeCenteringYForce());

        const rootId = rootPersonIdRef.current;
        // ── Reheat on root change or reset ──
        if (shouldReheatRef.current) {
            shouldReheatRef.current = false;

            // Deterministic initial Y from topological pre-sorter
            const clusterY = computeFamilyClusterY(
                stableGraphData.nodes as SimNode[],
                stableGraphData.links as Array<{ source: string | object; target: string | object; type: string }>,
            );

            for (const node of stableGraphData.nodes) {
                const n = node as SimNode & { fx?: number; fy?: number };
                const fixedX = yearToX(n.effectiveBirthYear ?? bounds.midYear, bounds.midYear);
                n.fx = fixedX;  // Always lock X to birth year
                n.x = fixedX;
                delete n.fy;    // Free Y for simulation
                n.y = (clusterY.get(n.id as string) ?? 0) + (Math.random() - 0.5) * 10;
                n.vx = 0;
                n.vy = 0;
            }
            isSimulatingRef.current = true;
            fg.d3ReheatSimulation();

            // Defer centering to onEngineStop once positions have settled
            if (rootId) {
                pendingFocalCenterRef.current = rootId;
            }
        } else {
            // First mount / API reload: ensure fx is set to birth year, restore saved fy
            const savedPos = savedPositionsRef.current;
            const clusterY = computeFamilyClusterY(stableGraphData.nodes, stableGraphData.links);
            for (const node of stableGraphData.nodes) {
                const n = node as SimNode & { fx?: number; fy?: number };
                const fixedX = yearToX(n.effectiveBirthYear ?? bounds.midYear, bounds.midYear);
                n.fx = fixedX;
                n.x = fixedX;
                if (savedPos[n.id as string]) {
                    n.fy = savedPos[n.id as string].y;
                } else {
                    // Seed Y from cluster topology (same as handleRefresh) so first
                    // load converges to the same layout as subsequent resets.
                    n.y = (clusterY.get(n.id as string) ?? 0) + (Math.random() - 0.5) * 10;
                    delete n.fy;
                }
            }
        }
    }, [stableGraphData, rootPersonId, genLevels]);

    // ── Node drag end — only pin Y (X stays locked to birth year) ──────────
    const handleNodeDragEnd = useCallback((node: NodeObject) => {
        const n = node as SimNode;
        if (typeof n.y === 'number') {
            (n as SimNode & { fy?: number }).fy = n.y;
        }
        // Keep fx locked to birth year
        const bounds = yearBoundsRef.current ?? { midYear: 1900, minYear: 1800, maxYear: 2000 };
        const fixedX = yearToX(n.effectiveBirthYear ?? bounds.midYear, bounds.midYear);
        (n as SimNode & { fx?: number }).fx = fixedX;
        n.x = fixedX;
        saveForceState();
    }, [saveForceState]);

    // ── Zoom tracking ──────────────────────────────────────────────────────
    const handleZoom = useCallback(({ k }: { k: number; x: number; y: number }) => {
        zoomLevelRef.current = k;

        // Skip saving the zoom if we haven't even processed our initial restore yet
        // The graph fires an initial onZoom on mount with default coords we don't want to persist
        if (!zoomRestoredRef.current && (initialState.zoom || initialState.openOnFocal)) return;

        const center = fgRef.current?.centerAt();
        if (!center) return;

        zoomStateRef.current = { k, cx: center.x, cy: center.y, midYear: yearBoundsRef.current?.midYear };
        if (zoomSaveTimerRef.current) clearTimeout(zoomSaveTimerRef.current);
        zoomSaveTimerRef.current = setTimeout(() => {
            saveForceState();
        }, 300);
    }, [initialState.zoom, initialState.openOnFocal, saveForceState]);

    // ── Restore zoom on mount ──────────────────────────────────────────────
    useEffect(() => {
        if (!stableGraphData || zoomRestoredRef.current) return;

        if (stableGraphData.nodes.length === 0) {
            zoomRestoredRef.current = true;
            return;
        }

        const showing = showingRef.current;
        const node = (stableGraphData.nodes as SimNode[]).find(n => n.id === showing);
        const laidOut = showing ? savedPositionsRef.current[showing] : undefined;
        // Without a place yet: once the layout has settled
        if (node && !laidOut) pendingFocalCenterRef.current = showing;
        const saved = node && laidOut
            ? { k: FOCAL_ZOOM, cx: node.x ?? laidOut.x, cy: laidOut.y }
            : shiftedZoom(initialState.zoom, yearBounds?.midYear);
        if (!saved) {
            zoomRestoredRef.current = true;
            setForceGraphReady(true);
            return;
        }

        setTimeout(() => {
            fgRef.current?.zoom(saved.k, 0);
            fgRef.current?.centerAt(saved.cx, saved.cy, 0);

            // Allow 50ms for programmatic zoom to settle before marking as restored
            // This prevents default mounting zooms from overriding the restored zoom
            setTimeout(() => {
                zoomRestoredRef.current = true;
                setForceGraphReady(true);
                // Not told by the zoom events above, which don't count until now
                if (saved === initialState.zoom) return;
                zoomStateRef.current = { ...saved, midYear: yearBounds?.midYear };
                saveForceState();
            }, 50);
        }, 100);
    }, [stableGraphData, initialState.zoom, yearBounds, saveForceState]);

    // ── Stay in place when the people are loaded anew ──────────────────────
    const placedDataRef = useRef<{ data: typeof stableGraphData; midYear?: number }>({ data: null });
    useEffect(() => {
        const before = placedDataRef.current;
        placedDataRef.current = { data: stableGraphData, midYear: yearBounds?.midYear };
        if (!before.data || !stableGraphData || before.data === stableGraphData || !zoomRestoredRef.current) return;
        const node = (stableGraphData.nodes as SimNode[]).find(n => n.id === showingRef.current);
        const y = node && savedPositionsRef.current[node.id as string]?.y;
        const center = fgRef.current?.centerAt();
        if (!center) return;
        if (stableGraphData.nodes.some(n => !savedPositionsRef.current[n.id as string])) settledRef.current = false;
        // Wasn't in the graph until now: once the layout has given them a place
        if (node && y === undefined) pendingFocalCenterRef.current = showingRef.current;
        if (node && typeof node.x === 'number' && y !== undefined) fgRef.current?.centerAt(node.x, y, 0);
        else if (before.midYear !== yearBounds?.midYear) {
            const moved = shiftedZoom({ k: 1, cx: center.x, cy: center.y, midYear: before.midYear }, yearBounds?.midYear);
            if (moved) fgRef.current?.centerAt(moved.cx, moved.cy, 0);
        }
    }, [stableGraphData, yearBounds]);

    const vizModeRef = useRef(dsState.vizMode);
    useEffect(() => { vizModeRef.current = dsState.vizMode; }, [dsState.vizMode]);

    // ── Cleanup on unmount ─────────────────────────────────────────────────
    useEffect(() => {
        return () => {
            saveForceState();
            if (zoomSaveTimerRef.current) clearTimeout(zoomSaveTimerRef.current);
            // Left before the camera got to the person: the next visit does it
            const showing = showingRef.current;
            const shown = zoomRestoredRef.current && stableGraphDataRef.current?.nodes.some(n => n.id === showing);
            const unseen = pendingFocalCenterRef.current ?? (shown ? null : showing);
            if (unseen && vizModeRef.current === 'force') useFocalStore.setState({ showOnGraph: unseen });
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    // ── Close dropdowns on outside click ──────────────────────────────────
    useEffect(() => {
        function handleClick(e: MouseEvent) {
            if (searchRef.current && !searchRef.current.contains(e.target as Node)) {
                setSearchFocused(false);
            }
        }
        document.addEventListener('mousedown', handleClick);
        return () => document.removeEventListener('mousedown', handleClick);
    }, []);

    // ── Mouse tracking for hover tooltip ──────────────────────────────────
    useEffect(() => {
        const container = containerRef.current;
        if (!container) return;
        const onMove = (e: MouseEvent) => {
            const rect = container.getBoundingClientRect();
            setTooltipPos({ x: e.clientX - rect.left, y: e.clientY - rect.top });
        };
        container.addEventListener('mousemove', onMove);
        return () => container.removeEventListener('mousemove', onMove);
    }, []);

    // ── Root person callbacks ──────────────────────────────────────────────
    const handleSetRoot = useCallback((id: string | null) => {
        // We no longer reheat on root change — keep the stable topological layout
        // and just update the visual highlighting and camera focus.
        const changed = id !== rootPersonIdRef.current;
        showingRef.current = id;
        // The first layout still moves people: to this person again once it has settled
        if (!settledRef.current) pendingFocalCenterRef.current = id;
        rootPersonIdRef.current = id;
        setRootPersonId(id);
        saveForceState(id);
        // Clear fan/pedigree view+expand state so the fresh root starts at default zoom
        if (changed) updateDs({ fanView: null, pedigreeView: null, pedigreeExpanded: null });

        // Always freeze simulation synchronously — this runs before the next rAF tick,
        // so nodes stop immediately instead of drifting until the forces effect fires.
        if (isSimulatingRef.current) {
            const gd = stableGraphDataRef.current;
            if (gd) {
                for (const node of gd.nodes) {
                    const n = node as SimNode & { fy?: number };
                    if (typeof n.y === 'number') n.fy = n.y;
                }
            }
            isSimulatingRef.current = false;
            pendingFocalCenterRef.current = null;
        }

        if (id && fgRef.current) {
            const gd = stableGraphDataRef.current;
            const node = gd && (gd.nodes as SimNode[]).find(n => n.id === id);
            if (node && typeof node.x === 'number' && typeof node.y === 'number') {
                fgRef.current.centerAt(node.x, node.y, 600);
                fgRef.current.zoom(FOCAL_ZOOM, 600);
            }
        }
    }, [saveForceState, updateDs]);

    // Changed elsewhere while the graph is open (Undo after View on graph)
    useEffect(() => {
        if (dsState.rootPersonId !== rootPersonIdRef.current) handleSetRoot(dsState.rootPersonId);
    }, [dsState.rootPersonId, handleSetRoot]);

    const focalPickerNodes = useMemo<FocalPickerNode[]>(() => {
        if (!stableGraphData) return [];
        return (stableGraphData.nodes as SimNode[]).map((n) => ({
            id: n.id as string,
            label: n.label,
            sex: n.sex,
            birthYear: n.birthYear,
        }));
    }, [stableGraphData]);

    // ── Search derived state ───────────────────────────────────────────────
    const matchingIds = useMemo<Set<string> | null>(() => {
        const q = searchQuery.trim().toLowerCase();
        if (!q || !stableGraphData) return null;
        // Word-based matching: every query word must appear in the label.
        const words = q.split(/\s+/).filter(Boolean);
        const ids = new Set<string>();
        for (const n of stableGraphData.nodes) {
            const label = (n as SimNode).label.toLowerCase();
            if (words.every(w => label.includes(w))) ids.add(n.id as string);
        }
        return ids;
    }, [searchQuery, stableGraphData]);

    const dropdownNodes = useMemo<SimNode[]>(() => {
        if (!matchingIds || !stableGraphData) return [];
        return (stableGraphData.nodes as SimNode[]).filter((n) => matchingIds.has(n.id as string)).slice(0, 8);
    }, [matchingIds, stableGraphData]);

    const focusNode = useCallback(
        (node: SimNode) => {
            if (!fgRef.current) return;
            leaveCameraToUser();
            const live = (stableGraphDataRef.current?.nodes as SimNode[] | undefined)
                ?.find((n) => n.id === node.id);
            if (live && typeof live.x === 'number' && typeof live.y === 'number') {
                fgRef.current.centerAt(live.x, live.y, 450);
                fgRef.current.zoom(2.8, 450);
            }
            setSearchQuery('');
            setSearchFocused(false);
        },
        [leaveCameraToUser],
    );

    // ── Who is under the pointer ───────────────────────────────────────────
    // Found by distance, not by the library, which reads a colour from a hidden canvas: browsers
    // that protect against fingerprinting (Brave) alter what is read, and then nobody is found.
    const personAt = useCallback((clientX: number, clientY: number, byFinger: boolean): SimNode | null => {
        const box = containerRef.current?.getBoundingClientRect();
        const at = box && fgRef.current?.screen2GraphCoords(clientX - box.left, clientY - box.top);
        if (!at) return null;
        return nearestPerson((stableGraphDataRef.current?.nodes ?? []) as SimNode[], at, zoomLevelRef.current, byFinger);
    }, []);
    const hoverPerson = (id: string | null) => {
        hoveredNodeIdRef.current = id;
        setHoveredNodeId(id);
    };

    // ── Pre-compute routing maps ───────────────────────────────────────────
    const childParentsMapRef = useRef<Map<string, SimNode[]>>(new Map()); // childId -> parents
    const spouseToChildrenMapRef = useRef<Map<string, string[]>>(new Map()); // "p1|p2" -> childIds
    useEffect(() => {
        if (!stableGraphData) return;
        const cpMap = new Map<string, SimNode[]>();
        const stcMap = new Map<string, string[]>();

        for (const l of stableGraphData.links) {
            if (l.type === 'parent_child') {
                const childId = typeof l.target === 'object' ? (l.target as SimNode).id : l.target;
                const parentId = typeof l.source === 'object' ? (l.source as SimNode).id : l.source;
                const parentNode = (stableGraphData.nodes as SimNode[]).find(n => n.id === parentId);
                if (parentNode && childId) {
                    if (!cpMap.has(childId as string)) cpMap.set(childId as string, []);
                    cpMap.get(childId as string)!.push(parentNode);
                }
            }
        }

        // Now populate spouse-to-children
        for (const [childId, parents] of cpMap.entries()) {
            if (parents.length >= 2) {
                // Ensure consistent key ordering
                const p1 = parents[0].id as string;
                const p2 = parents[1].id as string;
                const key = p1 < p2 ? `${p1}|${p2}` : `${p2}|${p1}`;
                if (!stcMap.has(key)) stcMap.set(key, []);
                stcMap.get(key)!.push(childId);
            }
        }

        childParentsMapRef.current = cpMap;
        spouseToChildrenMapRef.current = stcMap;
    }, [stableGraphData]);

    // ── Canvas drawing ─────────────────────────────────────────────────────
    const isDark = theme === 'dark';

    const drawNode = useCallback(
        (node: NodeObject, ctx: CanvasRenderingContext2D, globalScale: number) => {
            const n = node as SimNode;
            const x = n.x ?? 0;
            const y = n.y ?? 0;
            const isMatch = matchingIds ? matchingIds.has(n.id as string) : true;
            const hasFilt = matchingIds !== null;
            const inLineage = genLevels ? genLevels.has(n.id as string) : true;
            const hasRoot = genLevels !== null;

            let alpha = 1;
            if (hasFilt && !isMatch) alpha = 0.12;
            if (hasRoot && !inLineage) alpha = Math.min(alpha, 0.12);

            const baseColor = sexColor(n.sex);
            const r = isMatch && hasFilt ? NODE_R * 1.3 : NODE_R;
            const coreR = Math.max(r, 2.5 / globalScale);

            ctx.globalAlpha = alpha;

            // Glow
            const grd = ctx.createRadialGradient(x, y, 0, x, y, coreR * 2.8);
            grd.addColorStop(0, baseColor + (isMatch && hasFilt ? '60' : '28'));
            grd.addColorStop(1, 'transparent');
            ctx.beginPath();
            ctx.arc(x, y, coreR * 2.8, 0, Math.PI * 2);
            ctx.fillStyle = grd;
            ctx.fill();

            // Highlight ring for matches when filter active
            if (isMatch && hasFilt) {
                ctx.beginPath();
                ctx.arc(x, y, coreR + 3, 0, Math.PI * 2);
                ctx.strokeStyle = baseColor + 'a0';
                ctx.lineWidth = 1.5 / globalScale;
                ctx.stroke();
            }

            // Core circle
            ctx.beginPath();
            ctx.arc(x, y, coreR, 0, Math.PI * 2);
            ctx.fillStyle = baseColor;
            ctx.fill();
            ctx.strokeStyle = isDark ? 'rgba(255,255,255,0.18)' : 'rgba(0,0,0,0.1)';
            ctx.lineWidth = 1.2 / globalScale;
            ctx.stroke();

            // Root person gold ring
            if (String(n.id) === rootPersonIdRef.current) {
                ctx.beginPath();
                ctx.arc(x, y, coreR + 4.5, 0, Math.PI * 2);
                ctx.strokeStyle = '#fbbf24';  // amber-400
                ctx.lineWidth = 2.5 / globalScale;
                ctx.stroke();
            }

            // Label
            if (globalScale >= 0.5) {
                const fontSize = Math.max(8, 10 / globalScale);
                ctx.font = `${fontSize}px 'Fira Code Variable', monospace`;
                ctx.textAlign = 'center';
                ctx.textBaseline = 'top';
                ctx.shadowColor = isDark ? 'rgba(0,0,0,0.85)' : 'rgba(255,255,255,0.95)';
                ctx.shadowBlur = 3;

                const isActive = (isMatch || !hasFilt) && (inLineage || !hasRoot);
                ctx.fillStyle = isDark
                    ? (isActive ? 'rgba(248,250,252,0.88)' : 'rgba(248,250,252,0.25)')
                    : (isActive ? 'rgba(15,23,42,0.82)' : 'rgba(15,23,42,0.2)');

                const parts = n.label.split(' ');
                const shortLabel = parts.length > 1 ? `${parts[0]} ${parts[parts.length - 1][0]}.` : n.label;
                ctx.fillText(shortLabel, x, y + coreR + 2 / globalScale);
                ctx.shadowBlur = 0;
            }

            ctx.globalAlpha = 1;
        },
        [matchingIds, genLevels, isDark],
    );

    const drawLink = useCallback(
        (link: LinkObject, ctx: CanvasRenderingContext2D, globalScale: number) => {
            const l = link as SimLink;
            if (l.type === 'spouse') {
                const src = typeof l.source === 'object' ? (l.source as SimNode) : null;
                const tgt = typeof l.target === 'object' ? (l.target as SimNode) : null;
                if (!src || !tgt) return;

                const hasFilt = matchingIds !== null;
                const srcMatch = hasFilt ? matchingIds!.has(src.id as string) : true;
                const tgtMatch = hasFilt ? matchingIds!.has(tgt.id as string) : true;
                const bothMatch = srcMatch && tgtMatch;

                const hasRoot = genLevels !== null;
                const srcInLineage = hasRoot ? genLevels!.has(src.id as string) : true;
                const tgtInLineage = hasRoot ? genLevels!.has(tgt.id as string) : true;
                const bothInLineage = srcInLineage && tgtInLineage;

                const isEnded = l.status === 'divorced' || l.status === 'widowed';

                const startX = src.x ?? 0;
                const startY = src.y ?? 0;
                const endX = tgt.x ?? 0;
                const endY = tgt.y ?? 0;
                const midX = (startX + endX) / 2;
                const midY = (startY + endY) / 2;

                const lineWidth = Math.max(1.5, 1.5 / globalScale);
                const dash = isEnded ? [5 * lineWidth, 5 * lineWidth] : [];
                const normalColor = isEnded ? 'rgba(251,146,60,0.75)' : 'rgba(251,191,36,0.85)';
                const lineageFocusColor = isDark ? `rgba(167,139,250,0.85)` : `rgba(139,92,246,0.75)`;

                // Does this marriage have children in the lineage?
                let hasLineageChildren = false;
                if (hasRoot) {
                    const sid = src.id as string;
                    const tid = tgt.id as string;
                    const key = sid < tid ? `${sid}|${tid}` : `${tid}|${sid}`;
                    const children = spouseToChildrenMapRef.current.get(key);
                    if (children) {
                        for (const childId of children) {
                            if (genLevels.has(childId)) {
                                hasLineageChildren = true;
                                break;
                            }
                        }
                    }
                }

                ctx.save();
                ctx.setLineDash(dash);
                ctx.lineWidth = lineWidth;

                if (hasRoot && srcInLineage !== tgtInLineage && hasLineageChildren) {
                    // Split drawing: exactly one spouse is in the lineage
                    let srcAlpha = srcInLineage ? 1 : 0.08;
                    if (hasFilt && !srcMatch) srcAlpha = 0.08;

                    let tgtAlpha = tgtInLineage ? 1 : 0.08;
                    if (hasFilt && !tgtMatch) tgtAlpha = 0.08;

                    // Src to Mid
                    ctx.globalAlpha = srcAlpha;
                    ctx.beginPath();
                    ctx.moveTo(startX, startY);
                    ctx.lineTo(midX, midY);
                    ctx.strokeStyle = srcInLineage ? lineageFocusColor : normalColor;
                    ctx.stroke();

                    // Mid to Tgt
                    ctx.globalAlpha = tgtAlpha;
                    ctx.beginPath();
                    ctx.moveTo(midX, midY);
                    ctx.lineTo(endX, endY);
                    ctx.strokeStyle = tgtInLineage ? lineageFocusColor : normalColor;
                    ctx.stroke();
                } else {
                    let alpha = 0.8;
                    if (hasFilt && !bothMatch) alpha = 0.08;
                    if (hasRoot && !bothInLineage) alpha = Math.min(alpha, 0.08);

                    ctx.globalAlpha = alpha;
                    ctx.beginPath();
                    ctx.moveTo(startX, startY);
                    ctx.lineTo(endX, endY);
                    // Use lineage color if BOTH are in lineage, otherwise fallback to normal
                    ctx.strokeStyle = (hasRoot && bothInLineage) ? lineageFocusColor : normalColor;
                    ctx.stroke();
                }

                ctx.restore();
            } else if (l.type === 'parent_child') {
                const src = typeof l.source === 'object' ? (l.source as SimNode) : null;
                const tgt = typeof l.target === 'object' ? (l.target as SimNode) : null;
                if (!src || !tgt) return;

                const parentNodes = childParentsMapRef.current.get(tgt.id as string);
                if (!parentNodes || parentNodes.length === 0) return;

                // Only draw the consolidated link ONCE
                if (parentNodes[0].id !== src.id) return;

                // Compute midpoint of all parents
                let startX = 0; let startY = 0;
                for (const p of parentNodes) {
                    startX += (p.x ?? 0);
                    startY += (p.y ?? 0);
                }
                startX /= parentNodes.length;
                startY /= parentNodes.length;

                const endX = tgt.x ?? 0;
                const endY = tgt.y ?? 0;

                const hasFilt = matchingIds !== null;
                const tgtId = tgt.id as string;
                let bothMatch = false;
                if (hasFilt) {
                    for (const p of parentNodes) {
                        if (matchingIds.has(p.id as string) && matchingIds.has(tgtId)) {
                            bothMatch = true;
                            break;
                        }
                    }
                } else {
                    bothMatch = true;
                }

                const hasRoot = genLevels !== null;
                let bothInLineage = false;
                if (hasRoot) {
                    for (const p of parentNodes) {
                        if (genLevels.has(p.id as string) && genLevels.has(tgtId)) {
                            bothInLineage = true;
                            break;
                        }
                    }
                } else {
                    bothInLineage = true;
                }

                let alpha = isDark ? 0.35 : 0.3;
                if (hasFilt && !bothMatch) alpha = 0.04;
                if (hasRoot && !bothInLineage) alpha = Math.min(alpha, 0.04);

                let isLineageFocus = false;
                if (hasRoot && bothInLineage) {
                    alpha = isDark ? 0.85 : 0.75;
                    isLineageFocus = true;
                }

                const color = isDark ?
                    (isLineageFocus ? `rgba(167,139,250,${alpha})` : `rgba(148,163,184,${alpha})`) :
                    (isLineageFocus ? `rgba(139,92,246,${alpha})` : `rgba(71,85,105,${alpha})`);

                let arrAlpha = isDark ? 0.45 : 0.4;
                if (hasFilt && !bothMatch) arrAlpha = 0.05;
                if (hasRoot && !bothInLineage) arrAlpha = Math.min(arrAlpha, 0.05);
                if (hasRoot && bothInLineage) arrAlpha = isDark ? 0.95 : 0.85;

                const arrowColor = isDark ?
                    (isLineageFocus ? `rgba(167,139,250,${arrAlpha})` : `rgba(148,163,184,${arrAlpha})`) :
                    (isLineageFocus ? `rgba(139,92,246,${arrAlpha})` : `rgba(71,85,105,${arrAlpha})`);

                ctx.save();

                const lineWidth = Math.max(1.5, 1.5 / globalScale);
                ctx.beginPath();
                ctx.moveTo(startX, startY);

                const cp1X = startX + (endX - startX) * 0.5;
                const cp1Y = startY;
                const cp2X = endX - (endX - startX) * 0.5;
                const cp2Y = endY;

                ctx.bezierCurveTo(cp1X, cp1Y, cp2X, cp2Y, endX, endY);
                ctx.strokeStyle = color;
                ctx.lineWidth = lineWidth;
                ctx.stroke();

                if (globalScale > 0.15 && arrowColor !== 'transparent') {
                    let angle = 0;
                    if (Math.abs(endX - startX) < 5) {
                        angle = Math.atan2(endY - startY, endX - startX);
                    } else {
                        angle = Math.atan2(endY - cp2Y, endX - cp2X);
                    }

                    const r = Math.max(NODE_R, 2.5 / globalScale) + Math.max(2, 2 / globalScale);
                    const tipX = endX - r * Math.cos(angle);
                    const tipY = endY - r * Math.sin(angle);

                    const arrowLen = Math.max(4, 5 / globalScale);
                    const arrowAngle = Math.PI / 7;

                    ctx.beginPath();
                    ctx.moveTo(tipX, tipY);
                    ctx.lineTo(tipX - arrowLen * Math.cos(angle - arrowAngle), tipY - arrowLen * Math.sin(angle - arrowAngle));
                    ctx.lineTo(tipX - arrowLen * Math.cos(angle + arrowAngle), tipY - arrowLen * Math.sin(angle + arrowAngle));
                    ctx.closePath();
                    ctx.fillStyle = arrowColor;
                    ctx.fill();
                }

                ctx.restore();
            }
        },
        [matchingIds, genLevels, isDark],
    );

    const drawBackground = useCallback(
        (ctx: CanvasRenderingContext2D) => {
            // Subtle grid
            const step = 80;
            ctx.beginPath();
            for (let x = -4000; x < 4000; x += step) {
                ctx.moveTo(x, -4000); ctx.lineTo(x, 4000);
            }
            for (let y = -4000; y < 4000; y += step) {
                ctx.moveTo(-4000, y); ctx.lineTo(4000, y);
            }
            ctx.strokeStyle = isDark ? 'rgba(255,255,255,0.022)' : 'rgba(0,0,0,0.022)';
            ctx.lineWidth = 1;
            ctx.stroke();

            // Zoom-dependent time bands
            const bounds = yearBoundsRef.current;
            if (!bounds) return;
            const { midYear } = bounds;
            const k = zoomLevelRef.current;

            const transform = ctx.getTransform();
            const scale = transform.a;
            const translateX = transform.e;
            const physicalWidth = ctx.canvas.width;

            const minGraphX = -translateX / scale - 300;
            const maxGraphX = (physicalWidth - translateX) / scale + 300;
            const minYear = minGraphX / PIXELS_PER_YEAR + midYear;
            const maxYear = maxGraphX / PIXELS_PER_YEAR + midYear;

            if (k < ZOOM_CENTURY_MAX) {
                // Century bands
                const centuryStart = Math.floor(minYear / 100) * 100;
                for (let century = centuryStart; century <= maxYear; century += 100) {
                    const x1 = yearToX(century, midYear);
                    const x2 = yearToX(century + 100, midYear);
                    const idx = ((century / 100) % 2 + 2) % 2;
                    ctx.fillStyle = isDark
                        ? (idx === 0 ? 'rgba(255,255,255,0.020)' : 'rgba(255,255,255,0.008)')
                        : (idx === 0 ? 'rgba(0,0,0,0.020)' : 'rgba(0,0,0,0.008)');
                    ctx.fillRect(x1, -4000, x2 - x1, 8000);
                    ctx.beginPath(); ctx.moveTo(x1, -4000); ctx.lineTo(x1, 4000);
                    ctx.strokeStyle = isDark ? 'rgba(255,255,255,0.06)' : 'rgba(0,0,0,0.06)';
                    ctx.lineWidth = 1;
                    ctx.stroke();
                }
            } else if (k < ZOOM_DECADE_MAX) {
                // Decade bands
                const decadeStart = Math.floor(minYear / 10) * 10;
                for (let decade = decadeStart; decade <= maxYear; decade += 10) {
                    const x1 = yearToX(decade, midYear);
                    const x2 = yearToX(decade + 10, midYear);
                    ctx.fillStyle = isDark
                        ? (decade % 20 === 0 ? 'rgba(255,255,255,0.018)' : 'rgba(255,255,255,0.006)')
                        : (decade % 20 === 0 ? 'rgba(0,0,0,0.018)' : 'rgba(0,0,0,0.006)');
                    ctx.fillRect(x1, -4000, x2 - x1, 8000);
                    ctx.beginPath(); ctx.moveTo(x1, -4000); ctx.lineTo(x1, 4000);
                    ctx.strokeStyle = isDark ? 'rgba(255,255,255,0.055)' : 'rgba(0,0,0,0.055)';
                    ctx.lineWidth = 1;
                    ctx.stroke();
                }
            }
            // No bands at year-level zoom (k >= ZOOM_DECADE_MAX) — too dense
        },
        [isDark],
    );

    // Dynamic time axis labels pinned to top of canvas in screen space
    const handleRenderFramePost = useCallback((ctx: CanvasRenderingContext2D) => {
        const bounds = yearBoundsRef.current;
        if (!bounds) return;
        const { midYear } = bounds;
        const transform = ctx.getTransform();
        const scale = transform.a;
        const translateX = transform.e;

        const cssWidth = dimsRef.current.width;
        if (!cssWidth) return;
        const physicalWidth = ctx.canvas.width;
        const dpr = physicalWidth / cssWidth;
        const k = zoomLevelRef.current;

        ctx.save();
        ctx.resetTransform();
        ctx.scale(dpr, dpr);

        // Solid background plate for the timeline
        ctx.fillStyle = isDark ? 'rgba(15,23,42,0.92)' : 'rgba(255,255,255,0.92)';
        ctx.fillRect(0, 0, cssWidth, 64);

        // Axis line at bottom of timeline plate
        ctx.beginPath();
        ctx.moveTo(0, 64);
        ctx.lineTo(cssWidth, 64);
        ctx.strokeStyle = isDark ? 'rgba(148,163,184,0.4)' : 'rgba(71,85,105,0.4)';
        ctx.lineWidth = 1;
        ctx.stroke();

        const labelColor = isDark ? 'rgba(241,245,249,0.95)' : 'rgba(15,23,42,0.95)';
        const tickColor = isDark ? 'rgba(148,163,184,0.5)' : 'rgba(71,85,105,0.5)';

        const minGraphX = -translateX / scale - 300;
        const maxGraphX = (physicalWidth - translateX) / scale + 300;
        const minYear = minGraphX / PIXELS_PER_YEAR + midYear;
        const maxYear = maxGraphX / PIXELS_PER_YEAR + midYear;

        const getScreenX = (graphX: number) => (graphX * scale + translateX) / dpr;

        if (k < ZOOM_CENTURY_MAX) {
            // Century labels
            ctx.font = 'bold 18px sans-serif';
            ctx.textBaseline = 'bottom';
            ctx.textAlign = 'center';
            ctx.fillStyle = labelColor;
            const centuryStart = Math.floor(minYear / 100) * 100;
            for (let century = centuryStart; century <= maxYear; century += 100) {
                const screenX = getScreenX(yearToX(century, midYear));
                if (screenX < -80 || screenX > cssWidth + 80) continue;
                // Tick mark
                ctx.beginPath();
                ctx.moveTo(screenX, 54);
                ctx.lineTo(screenX, 64);
                ctx.strokeStyle = tickColor;
                ctx.lineWidth = 2;
                ctx.stroke();
                ctx.fillText(`${century}`, screenX, 48);
            }
        } else if (k < ZOOM_DECADE_MAX) {
            // Decade labels
            ctx.font = '600 15px sans-serif';
            ctx.textBaseline = 'bottom';
            ctx.textAlign = 'center';
            ctx.fillStyle = labelColor;
            const decadeStart = Math.floor(minYear / 10) * 10;
            for (let decade = decadeStart; decade <= maxYear; decade += 10) {
                const screenX = getScreenX(yearToX(decade, midYear));
                if (screenX < -60 || screenX > cssWidth + 60) continue;
                ctx.beginPath();
                ctx.moveTo(screenX, 56);
                ctx.lineTo(screenX, 64);
                ctx.strokeStyle = tickColor;
                ctx.lineWidth = 1.5;
                ctx.stroke();
                ctx.fillText(`${decade}s`, screenX, 50);
            }
        } else {
            // Year labels
            ctx.font = '500 13px sans-serif';
            ctx.textBaseline = 'bottom';
            ctx.textAlign = 'center';
            ctx.fillStyle = labelColor;
            const yearStart = Math.floor(minYear);
            for (let yr = yearStart; yr <= maxYear; yr++) {
                const screenX = getScreenX(yearToX(yr, midYear));
                if (screenX < -40 || screenX > cssWidth + 40) continue;
                ctx.beginPath();
                ctx.moveTo(screenX, 58);
                ctx.lineTo(screenX, 64);
                ctx.strokeStyle = tickColor;
                ctx.lineWidth = 1;
                ctx.stroke();
                ctx.fillText(`${yr}`, screenX, 52);
            }
        }

        ctx.restore();
    }, [isDark]);

    const getParentChildLinkColor = useCallback((link: LinkObject) => {
        const l = link as SimLink;
        if (l.type !== 'parent_child') return 'transparent';
        const srcId = typeof l.source === 'object' ? String((l.source as NodeObject).id) : String(l.source);
        const tgtId = typeof l.target === 'object' ? String((l.target as NodeObject).id) : String(l.target);

        const hasFilt = matchingIds !== null;
        const bothMatch = hasFilt ? (matchingIds.has(srcId) && matchingIds.has(tgtId)) : true;

        const hasRoot = genLevels !== null;
        const bothInLineage = hasRoot ? (genLevels.has(srcId) && genLevels.has(tgtId)) : true;

        let alpha = isDark ? 0.35 : 0.3;
        if (hasFilt && !bothMatch) alpha = 0.04;
        if (hasRoot && !bothInLineage) alpha = Math.min(alpha, 0.04);

        if (hasRoot && bothInLineage) {
            alpha = isDark ? 0.85 : 0.75;
            return isDark ? `rgba(167,139,250,${alpha})` : `rgba(139,92,246,${alpha})`;
        }

        return isDark ? `rgba(148,163,184,${alpha})` : `rgba(71,85,105,${alpha})`;
    }, [matchingIds, genLevels, isDark]);

    const getParentChildArrowColor = useCallback((link: LinkObject) => {
        const l = link as SimLink;
        if (l.type !== 'parent_child') return 'transparent';
        const srcId = typeof l.source === 'object' ? String((l.source as NodeObject).id) : String(l.source);
        const tgtId = typeof l.target === 'object' ? String((l.target as NodeObject).id) : String(l.target);

        const hasFilt = matchingIds !== null;
        const bothMatch = hasFilt ? (matchingIds.has(srcId) && matchingIds.has(tgtId)) : true;

        const hasRoot = genLevels !== null;
        const bothInLineage = hasRoot ? (genLevels.has(srcId) && genLevels.has(tgtId)) : true;

        let alpha = isDark ? 0.45 : 0.4;
        if (hasFilt && !bothMatch) alpha = 0.05;
        if (hasRoot && !bothInLineage) alpha = Math.min(alpha, 0.05);

        if (hasRoot && bothInLineage) {
            alpha = isDark ? 0.95 : 0.85;
            return isDark ? `rgba(167,139,250,${alpha})` : `rgba(139,92,246,${alpha})`;
        }

        return isDark ? `rgba(148,163,184,${alpha})` : `rgba(71,85,105,${alpha})`;
    }, [matchingIds, genLevels, isDark]);

    // One of two fingers was pinching, wherever it is lifted.
    const touchesRef = useRef({ down: 0, multiple: false });
    const countTouches = (e: React.TouchEvent) => {
        const down = e.touches.length;
        touchesRef.current = { down, multiple: down > 1 || (touchesRef.current.multiple && touchesRef.current.down > 0) };
    };
    // With a preview open the graph is above its backdrop, so that it can be moved: a click
    // anywhere on it, moving aside, closes the preview, also one on another person.
    const pressRef = useRef({ x: 0, y: 0, moved: false, onGraph: false });
    useEffect(() => {
        // Runs before handlePointerDown: a press elsewhere, as on the preview's text, is no click
        // on the graph when it ends there
        const pressed = () => { pressRef.current.onGraph = false; };
        window.addEventListener('pointerdown', pressed, true);
        return () => window.removeEventListener('pointerdown', pressed, true);
    }, []);
    const notePointer = (e: React.PointerEvent) => setByMouse(e.pointerType === 'mouse');
    const handlePointerMove = (e: React.PointerEvent) => {
        notePointer(e);
        const press = pressRef.current;
        if (press.onGraph && Math.hypot(e.clientX - press.x, e.clientY - press.y) > CLICK_DISTANCE) press.moved = true;
        const hovered = e.pointerType === 'mouse' && e.buttons === 0 ? personAt(e.clientX, e.clientY, false) : null;
        hoverPerson(hovered ? String(hovered.id) : null);
    };
    const handlePointerDown = (e: React.PointerEvent) => {
        notePointer(e);
        if (e.pointerType !== 'touch') touchesRef.current.multiple = false;
        pressRef.current = { x: e.clientX, y: e.clientY, moved: false, onGraph: true };
        leaveCameraToUser();
    };
    /** From the middle of the person to where they were clicked, in the graph's own units. */
    const clickOffsetRef = useRef({ x: 0, y: 0 });
    // Not the library's onNodeClick: it takes a finger that trembles by a pixel for a drag.
    const handlePointerUp = (e: React.PointerEvent) => {
        const press = pressRef.current;
        if (e.button !== 0 || !press.onGraph || press.moved || touchesRef.current.multiple) return;
        press.onGraph = false;
        if (Math.hypot(e.clientX - press.x, e.clientY - press.y) > CLICK_DISTANCE) return;
        if (clickedNodeRef.current) return closePreview();
        const { clientX, clientY } = e;
        const person = personAt(clientX, clientY, e.pointerType !== 'mouse');
        if (!person) return;
        // After this press's own click event, which would otherwise land on the card
        setTimeout(() => {
            const box = containerRef.current?.getBoundingClientRect();
            if (!box) return;
            // Where the pointer is, so the click card appears at the same spot as the hover card,
            // making the transition look like an expansion.
            const at = { x: clientX - box.left, y: clientY - box.top };
            const inGraph = fgRef.current?.screen2GraphCoords(at.x, at.y);
            clickOffsetRef.current = inGraph ? { x: inGraph.x - (person.x ?? 0), y: inGraph.y - (person.y ?? 0) } : { x: 0, y: 0 };
            setClickedNode(person);
            setClickedNodeScreenPos(at);
        }, 30);
    };
    const closePreview = () => { setClickedNode(null); hoverPerson(null); };

    // The card follows its person when the graph is moved or zoomed, still settles, or its panel
    // changes size (a turned phone)
    const followNode = useCallback(() => {
        const node = clickedNodeRef.current;
        if (typeof node?.x !== 'number' || typeof node.y !== 'number') return;
        const at = fgRef.current?.graph2ScreenCoords(node.x + clickOffsetRef.current.x, node.y + clickOffsetRef.current.y);
        if (at) setClickedNodeScreenPos(prev => prev && Math.hypot(prev.x - at.x, prev.y - at.y) < 0.5 ? prev : at);
    }, []);
    useEffect(followNode, [dims, followNode]);
    const handleFrame = useCallback((ctx: CanvasRenderingContext2D) => { handleRenderFramePost(ctx); followNode(); }, [handleRenderFramePost, followNode]);

    // ── Fullscreen ─────────────────────────────────────────────────────────
    useEffect(() => {
        const onFsChange = () => setIsFullscreen(!!document.fullscreenElement);
        document.addEventListener('fullscreenchange', onFsChange);
        return () => document.removeEventListener('fullscreenchange', onFsChange);
    }, []);

    const toggleFullscreen = useCallback(async () => {
        if (!panelRef.current) return;
        try {
            if (!document.fullscreenElement) {
                await panelRef.current.requestFullscreen();
            } else {
                await document.exitFullscreen();
            }
        } catch { /* fullscreen not supported */ }
    }, []);

    // ── Refresh (clears saved layout so graph re-settles from scratch) ─────
    const handleRefresh = useCallback(() => {
        savedPositionsRef.current = {};
        zoomStateRef.current = null;
        updateDs({ positions: {}, zoom: null });
        // Trigger a full re-layout through the forces useEffect
        shouldReheatRef.current = true;
        const gd = stableGraphDataRef.current;
        if (gd && fgRef.current) {
            // Use topological pre-sorter for deterministic initial placement
            const clusterY = computeFamilyClusterY(
                gd.nodes as SimNode[],
                gd.links as Array<{ source: string | object; target: string | object; type: string }>,
            );
            const bounds = yearBoundsRef.current;
            for (const node of gd.nodes) {
                const n = node as SimNode & { fx?: number; fy?: number };
                const fixedX = bounds ? yearToX(n.effectiveBirthYear ?? bounds.midYear, bounds.midYear) : 0;
                n.x = fixedX;
                n.fx = fixedX;  // Keep X locked to birth year
                n.y = (clusterY.get(n.id as string) ?? 0) + (Math.random() - 0.5) * 10;
                n.vx = 0;
                n.vy = 0;
                delete n.fy;  // Free Y for simulation
            }
            isSimulatingRef.current = true;
            fgRef.current.d3ReheatSimulation();
            fgRef.current.zoomToFit(600, 80);
            // Queue focal center for when simulation settles
            if (rootPersonIdRef.current) {
                pendingFocalCenterRef.current = rootPersonIdRef.current;
            }
        }
        refetch();
    }, [refetch, updateDs]);

    const handleUnifiedResetView = useCallback(() => {
        leaveCameraToUser();
        if (dsState.vizMode === 'force') fgRef.current?.zoomToFit(400, 60);
        else if (dsState.vizMode === 'fan') fanRef.current?.resetView();
        else pedigreeRef.current?.resetView();
    }, [dsState.vizMode, leaveCameraToUser]);

    // ── Render ─────────────────────────────────────────────────────────────
    const isEmpty = !isLoading && !isError && (stableGraphData?.nodes.length ?? 0) === 0;
    const nodeCount = stableGraphData?.nodes.length ?? 0;
    const linkCount = stableGraphData?.links.length ?? 0;
    const matchCount = matchingIds?.size ?? 0;

    // Find person: force mode only. From md up the pickers are toolbar items after the mode
    // switch (not PageShell's search, which comes first), so switching modes doesn't move the
    // buttons. On phones they are PageShell's search: the full-width row above the chip row,
    // whose sideways scrolling would clip their lists.
    const phone = useBreakpoint() === 'mobile';
    const compact = dims.width < COMPACT_WIDTH;
    const legendOpen = dsState.legendOpen ?? !compact;
    const setLegendOpen = (open: boolean) => updateDs({ legendOpen: open });
    const findPerson = dsState.vizMode === 'force' && !isLoading && !isError && nodeCount > 0 ? (
        <div ref={searchRef} className="relative">
            <div className="flex items-center gap-1 h-8 pointer-coarse:h-auto rounded-md border border-input bg-background px-2 ring-offset-background focus-within:outline-none focus-within:ring-2 focus-within:ring-ring focus-within:ring-offset-2">
                <Search className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
                <input
                    type="text"
                    value={searchQuery}
                    onChange={(e) => { setSearchFocused(true); setSearchQuery(e.target.value); setSearchActiveIndex(-1); }}
                    onFocus={() => setSearchFocused(true)}
                    // It keeps the focus after a pick or Escape
                    onClick={() => setSearchFocused(true)}
                    onKeyDown={(e) => {
                        if (!searchFocused && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) { e.preventDefault(); setSearchFocused(true); return; }
                        if (e.key === 'ArrowDown') { e.preventDefault(); setSearchActiveIndex(i => Math.min(i + 1, dropdownNodes.length - 1)); }
                        else if (e.key === 'ArrowUp') { e.preventDefault(); setSearchActiveIndex(i => Math.max(i - 1, 0)); }
                        else if (e.key === 'Enter' && searchFocused && dropdownNodes[searchActiveIndex]) { e.preventDefault(); focusNode(dropdownNodes[searchActiveIndex]); }
                        else if (e.key === 'Escape') { setSearchFocused(false); setSearchActiveIndex(-1); }
                    }}
                    placeholder="Find person…"
                    className="w-36 max-md:w-auto max-md:min-w-0 max-md:flex-1 bg-transparent text-base md:text-xs outline-none placeholder:text-muted-foreground"
                />
                {searchQuery && (
                    <>
                        {matchingIds && (
                            <span className="text-[10px] font-mono text-muted-foreground">{matchCount}</span>
                        )}
                        <button onClick={() => { setSearchQuery(''); setSearchFocused(false); setSearchActiveIndex(-1); }}
                            aria-label="Clear search"
                            className="text-muted-foreground hover:text-foreground pointer-coarse:-mr-2">
                            <X className="h-3 w-3" />
                        </button>
                    </>
                )}
            </div>
            {searchFocused && dropdownNodes.length > 0 && (
                <div data-testid="find-person-results" className="absolute right-0 top-full mt-1.5 w-56 max-md:w-[calc(100vw-1.5rem)] z-50 rounded-lg border border-border bg-card shadow-xl max-h-[calc(100dvh-8rem)] overflow-y-auto">
                    {dropdownNodes.map((node, i) => (
                        <button
                            key={node.id as string}
                            onMouseDown={(e) => { e.preventDefault(); focusNode(node); }}
                            onMouseMove={whenMoved(() => setSearchActiveIndex(i))}
                            className={`w-full px-3 py-1.5 text-left text-xs flex items-center gap-2 transition-colors ${i === searchActiveIndex ? 'bg-accent text-accent-foreground' : 'hover:bg-muted/40'}`}
                        >
                            <span
                                className="inline-block w-2 h-2 rounded-full shrink-0"
                                style={{ background: sexColor(node.sex) }}
                            />
                            <span className="flex-1 min-w-0 [overflow-wrap:anywhere]">{node.label}</span>
                            {node.birthYear && (
                                <span className="font-mono shrink-0 opacity-60">b.&nbsp;{node.birthYear}</span>
                            )}
                        </button>
                    ))}
                    {matchCount > 8 && (
                        <p className="px-3 py-1.5 text-[10px] text-muted-foreground border-t border-border">
                            +{matchCount - 8} more — refine your search
                        </p>
                    )}
                </div>
            )}
        </div>
    ) : undefined;

    const focalPicker = !isLoading && !isError && nodeCount > 0 ? (
        <FocalPersonPicker
            nodes={focalPickerNodes}
            value={rootPersonId}
            onChange={handleSetRoot}
        />
    ) : undefined;

    const toolbar = (
        <>
            {/* Visualization mode toggle — icons + text labels, icons only on phones */}
            <div className="flex gap-1 shrink-0">
                {(
                    [
                        ['force', GitBranch, 'Force Graph'],
                        ['fan', CircleDot, 'Fan Chart'],
                        ['pedigree', Network, 'Pedigree'],
                    ] as const
                ).map(([mode, Icon, label]) => (
                    <button
                        key={mode}
                        onClick={() => updateDs({ vizMode: mode })}
                        title={label}
                        aria-label={label}
                        aria-pressed={dsState.vizMode === mode}
                        className={`px-2.5 py-1 max-md:h-8 max-md:w-10 max-md:justify-center rounded-md text-xs font-medium transition-colors flex items-center gap-1.5 ${
                            dsState.vizMode === mode
                                ? 'bg-primary text-primary-foreground'
                                : 'bg-muted text-muted-foreground hover:bg-muted/80'
                        }`}
                    >
                        <Icon className="h-3 w-3 max-md:h-4 max-md:w-4" />{!phone && label}
                    </button>
                ))}
            </div>

            {!phone && focalPicker}
            {!phone && findPerson}

            {/* Stats — right-aligned, all modes; after the controls on phones */}
            {!isLoading && !isError && nodeCount > 0 && (
                <span className="ml-auto max-md:order-last text-xs text-muted-foreground shrink-0 font-mono">
                    {nodeCount} people · {linkCount} connections
                </span>
            )}

            {/* Icon controls */}
            <div className={`flex items-center gap-1 ${nodeCount > 0 ? '' : 'ml-auto'}`}>
                {/* Reset graph — force mode only */}
                {dsState.vizMode === 'force' && (
                    <button onClick={handleRefresh}
                        className="h-8 w-8 rounded-md flex items-center justify-center text-muted-foreground hover:text-foreground hover:bg-muted/40 transition-colors"
                        title="Reload graph (resets layout)">
                        <RefreshCw className="h-3.5 w-3.5" />
                    </button>
                )}
                {/* Reset view — all modes */}
                <button onClick={handleUnifiedResetView}
                    className="h-8 w-8 rounded-md flex items-center justify-center text-muted-foreground hover:text-foreground hover:bg-muted/40 transition-colors"
                    title="Reset view">
                    <Scan className="h-3.5 w-3.5" />
                </button>
                {/* Not on iPhones, which only show videos fullscreen */}
                {document.fullscreenEnabled && (
                    <button onClick={toggleFullscreen}
                        className="h-8 w-8 rounded-md flex items-center justify-center text-muted-foreground hover:text-foreground hover:bg-muted/40 transition-colors"
                        title={isFullscreen ? 'Exit fullscreen' : 'Fullscreen'}>
                        {isFullscreen ? <Minimize2 className="h-3.5 w-3.5" /> : <Maximize2 className="h-3.5 w-3.5" />}
                    </button>
                )}
            </div>
        </>
    );

    return (
        <PageShell title="Graph" search={phone && focalPicker ? <>{focalPicker}{findPerson}</> : undefined} toolbar={toolbar} bodyClassName="overflow-clip">
            <div
                ref={panelRef}
                // Fullscreen, it is outside the app frame, which pads for the safe areas
                className={cn('flex flex-col h-full', isFullscreen && 'pt-[env(safe-area-inset-top)] pr-[env(safe-area-inset-right)] pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)]')}
            >
                {/* Canvas */}
                {/* No gesture is the browser's here, also on what lies over the charts */}
                <div ref={containerRef} className="relative flex-1 overflow-clip min-h-0 min-w-0" style={{ touchAction: 'none' }}>
                    {isLoading && (
                        <div className="absolute inset-0 flex items-center justify-center p-16">
                            <div className="w-full space-y-3">
                                <Skeleton className="h-3 w-3/4 mx-auto" />
                                <Skeleton className="h-3 w-1/2 mx-auto" />
                                <Skeleton className="h-3 w-2/3 mx-auto" />
                            </div>
                        </div>
                    )}

                    {isError && (
                        <div className="absolute inset-0 flex items-center justify-center">
                            <div className="text-center space-y-2 text-muted-foreground">
                                <GitBranch className="h-10 w-10 mx-auto opacity-30" />
                                <p className="text-sm">Could not load graph data</p>
                                <button onClick={() => refetch()}
                                    className="text-xs underline underline-offset-2 hover:text-foreground transition-colors">
                                    Try again
                                </button>
                            </div>
                        </div>
                    )}

                    {isEmpty && (
                        <div className="absolute inset-0 flex items-center justify-center">
                            <div className="text-center space-y-2 text-muted-foreground">
                                <Network className="h-10 w-10 mx-auto opacity-25" />
                                <p className="text-sm font-medium">No people yet</p>
                                <p className="text-xs opacity-60">Add family members to see the graph</p>
                            </div>
                        </div>
                    )}

                    {/* Fan Chart — kept mounted once data is ready to preserve zoom/pan state */}
                    {!isLoading && !isError && (
                        <div
                            className="absolute inset-0"
                            style={{
                                visibility: dsState.vizMode === 'fan' ? 'visible' : 'hidden',
                                pointerEvents: dsState.vizMode === 'fan' ? 'auto' : 'none',
                            }}
                        >
                            <FanChartPanel
                                ref={fanRef}
                                nodes={graphData?.nodes ?? []}
                                links={graphData?.links ?? []}
                                rootPersonId={rootPersonId}
                                maxGen={dsState.fanMaxGen}
                                onMaxGenChange={(g) => updateDs({ fanMaxGen: g })}
                                onRootChange={(id) => handleSetRoot(id)}
                                initialView={dsState.fanView}
                                onViewChange={(view) => updateDs({ fanView: view })}
                                legendOpen={dsState.legendOpen}
                                onLegendOpenChange={setLegendOpen}
                            />
                        </div>
                    )}

                    {/* Pedigree Chart — kept mounted once data is ready to preserve zoom/pan state */}
                    {!isLoading && !isError && (
                        <div
                            className="absolute inset-0"
                            style={{
                                visibility: dsState.vizMode === 'pedigree' ? 'visible' : 'hidden',
                                pointerEvents: dsState.vizMode === 'pedigree' ? 'auto' : 'none',
                            }}
                        >
                            <PedigreePanel
                                ref={pedigreeRef}
                                nodes={graphData?.nodes ?? []}
                                links={graphData?.links ?? []}
                                rootPersonId={rootPersonId}
                                orientation={dsState.pedigreeOrientation}
                                onOrientationChange={(o) => updateDs({ pedigreeOrientation: o })}
                                onRootChange={(id) => handleSetRoot(id)}
                                initialView={dsState.pedigreeView}
                                onViewChange={(view) => updateDs({ pedigreeView: view })}
                                initialExpanded={dsState.pedigreeExpanded}
                                onExpandChange={(expanded) => updateDs({ pedigreeExpanded: expanded })}
                            />
                        </div>
                    )}

                    {/* Force Graph — kept mounted once data is ready to preserve zoom/pan state.
                         Hidden via CSS (not unmounted) when switching to fan/pedigree so the
                         D3 zoom transform is not lost on mode toggle. */}
                    {!isLoading && !isError && nodeCount > 0 && (
                        <div
                            className="absolute inset-0"
                            style={{
                                visibility: dsState.vizMode === 'force' ? 'visible' : 'hidden',
                                pointerEvents: dsState.vizMode === 'force' ? 'auto' : 'none',
                                opacity: forceGraphReady ? 1 : 0,
                                cursor: hoveredNodeId ? 'pointer' : undefined,
                                // Between the open preview's backdrop (20) and its card (30)
                                zIndex: clickedNode ? 25 : undefined,
                            }}
                            // Capture: the library stops these events on the canvas
                            onTouchStartCapture={countTouches}
                            onTouchEndCapture={countTouches}
                            onTouchCancelCapture={countTouches}
                            onPointerMoveCapture={handlePointerMove}
                            onPointerLeave={() => hoverPerson(null)}
                            onWheelCapture={leaveCameraToUser}
                            onPointerDownCapture={handlePointerDown}
                            onPointerUpCapture={handlePointerUp}
                        >
                            <ForceGraph2D
                                ref={fgRef as React.RefObject<ForceGraphMethods>}
                                width={dims.width}
                                height={dims.height}
                                backgroundColor="transparent"
                                graphData={stableGraphData as unknown as { nodes: NodeObject[]; links: LinkObject[] }}
                                nodeId="id"
                                nodeLabel=""
                                nodeRelSize={NODE_R}
                                nodeCanvasObject={drawNode}
                                nodeCanvasObjectMode={() => 'replace'}
                                linkColor={getParentChildLinkColor}
                                linkWidth={() => 0}
                                linkDirectionalArrowLength={() => 0}
                                linkDirectionalArrowRelPos={1}
                                linkDirectionalArrowColor={getParentChildArrowColor}
                                linkCanvasObject={drawLink}
                                linkCanvasObjectMode={(link: LinkObject) => ((link as SimLink).type === 'spouse' || (link as SimLink).type === 'parent_child') ? 'replace' : undefined}
                                onNodeDragEnd={handleNodeDragEnd}
                                onZoom={handleZoom}
                                onRenderFramePre={drawBackground}
                                onRenderFramePost={handleFrame}
                                onEngineStop={handleEngineStop}
                                cooldownTicks={150}
                                d3AlphaDecay={0.022}
                                d3VelocityDecay={0.3}
                                minZoom={0.1}
                                maxZoom={10}
                                // (with a preview open, a mouse moves the graph too)
                                enableNodeDrag={byMouse && !clickedNode}
                                enableZoomInteraction
                                enablePanInteraction
                            />
                        </div>
                    )}

                    {/* Hover tooltip — force mode only, hidden when click card is open */}
                    {dsState.vizMode === 'force' && byMouse && hoveredNodeId && !clickedNode && (
                        <div
                            data-testid="person-hover-card"
                            className="pointer-events-none absolute z-50"
                            style={{
                                left: tooltipPos.x + 16,
                                top: tooltipPos.y + 16,
                                transform: tooltipPos.x > dims.width - 280 ? 'translateX(calc(-100% - 32px))' : undefined,
                            }}
                        >
                            <div className="w-60 rounded-xl border border-border bg-card p-3 shadow-lg text-card-foreground">
                                <PersonHoverCard id={hoveredNodeId} />
                            </div>
                        </div>
                    )}

                    {/* Click preview card — force mode only */}
                    {dsState.vizMode === 'force' && clickedNode && clickedNodeScreenPos && (
                        <PersonPreviewCard
                            personId={String(clickedNode.id)}
                            label={clickedNode.label}
                            sex={clickedNode.sex}
                            primaryAsset={clickedNode.primaryAsset ?? null}
                            birthLine={lifeLine('b. ', clickedNode.birthYear, clickedNode.birthPlace)}
                            deathLine={lifeLine('d. ', clickedNode.deathYear, clickedNode.deathPlace)}
                            spouseLabel={resolveSpouseLabel(String(clickedNode.id), graphData?.links ?? [], graphNodeMap)}
                            screenX={clickedNodeScreenPos.x}
                            screenY={clickedNodeScreenPos.y}
                            containerWidth={dims.width}
                            containerHeight={dims.height}
                            isMobile={compact}
                            onClose={closePreview}
                            onMakeFocal={(id) => { handleSetRoot(id); setClickedNode(null); }}
                            onViewProfile={(id) => navigate({ to: '/people/$id', params: { id } })}
                        />
                    )}

                    {/* Legend — force mode only */}
                    {dsState.vizMode === 'force' && !isLoading && !isError && nodeCount > 0 && (
                        <GraphLegend open={legendOpen} onOpenChange={clickedNode ? closePreview : setLegendOpen} raised={!!clickedNode} />
                    )}
                </div>
            </div>
        </PageShell>
    );
}
