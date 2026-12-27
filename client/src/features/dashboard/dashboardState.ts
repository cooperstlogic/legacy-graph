import type { ViewState } from './panZoom';

// Single localStorage key covering all three viz modes.
const DS_KEY = 'dashboard-state-v1';

// Legacy key — read once during migration from the force-only state shape.
const LEGACY_FORCE_KEY = 'fg-state-v5';

/** The force graph's zoom and the middle of its view. People stand at their birth year, counted
 *  from `midYear`, the middle of the tree's years when it was saved: it changes with the tree. */
export interface ForceZoom { k: number; cx: number; cy: number; midYear?: number }

export interface DashboardState {
    rootPersonId: string | null;
    vizMode: 'force' | 'fan' | 'pedigree';
    positions: Record<string, { x: number; y: number }>;
    zoom: ForceZoom | null;
    fanMaxGen: number;
    pedigreeOrientation: 'horizontal' | 'vertical';
    fanView: ViewState | null;
    pedigreeView: ViewState | null;
    pedigreeExpanded: { up: string[]; down: string[]; siblings: string[] } | null;
    /** The focal person that fanView, pedigreeView and pedigreeExpanded were saved for. */
    viewsOf?: string | null;
    /** The force graph opens on the focal person, not where it was left. Not saved. */
    openOnFocal?: boolean;
    /** Whether the charts' legends are open. null until the user chooses: closed in compact charts. */
    legendOpen: boolean | null;
}

export const DS_DEFAULTS: DashboardState = {
    rootPersonId: null,
    vizMode: 'force',
    positions: {},
    zoom: null,
    fanMaxGen: 4,
    pedigreeOrientation: 'horizontal',
    fanView: null,
    pedigreeView: null,
    pedigreeExpanded: null,
    legendOpen: null,
};

export function loadDashboardState(): DashboardState {
    try {
        const raw = localStorage.getItem(DS_KEY);
        if (raw) return { ...DS_DEFAULTS, ...(JSON.parse(raw) as Partial<DashboardState>) };
        const old = localStorage.getItem(LEGACY_FORCE_KEY);
        if (old) {
            const p = JSON.parse(old) as {
                positions?: Record<string, { x: number; y: number }>;
                zoom?: { k: number; cx: number; cy: number } | null;
                rootPersonId?: string | null;
            };
            const migrated = {
                ...DS_DEFAULTS,
                positions: p.positions ?? {},
                zoom: p.zoom ?? null,
                rootPersonId: p.rootPersonId ?? null,
            };
            saveDashboardState(migrated);
            return migrated;
        }
    } catch { /* ignore */ }
    return { ...DS_DEFAULTS };
}

/** The force graph's zoom when it goes to the focal person. */
export const FOCAL_ZOOM = 1.4;

/** The saved state for this focal person: another one (picked on the Map), or one the user asked
 *  to see (`show`: View on graph), is shown from the start, in the force graph in the middle. */
export function forFocalPerson(state: DashboardState, focalPersonId: string | null, show = false): DashboardState {
    const own = !show && (state.viewsOf === undefined || state.viewsOf === focalPersonId);
    return {
        ...state,
        rootPersonId: focalPersonId,
        ...(own ? {} : { fanView: null, pedigreeView: null, pedigreeExpanded: null }),
        openOnFocal: !own && focalPersonId !== null,
    };
}

export function saveDashboardState(state: DashboardState): void {
    try { localStorage.setItem(DS_KEY, JSON.stringify(state)); } catch { /* ignore */ }
}
