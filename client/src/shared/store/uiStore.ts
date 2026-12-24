import { create } from 'zustand';

export type StoriesSortKey = 'date' | 'alpha' | 'created' | 'modified';
export type DashboardVizMode = 'force' | 'fan' | 'pedigree';

/** The person page's desktop columns (SPECIFICATION.md §6.5.1). */
export type PersonPanel = 'identity' | 'timeline' | 'context';

export interface PersonPanelsState {
    /** Each column's share of the width in percent, as if none were collapsed (sums to 100),
     *  so a collapsed column expands to the size it had. */
    sizes: Record<PersonPanel, number>;
    collapsed: Record<PersonPanel, boolean>;
}

export const DEFAULT_PERSON_PANELS: PersonPanelsState = {
    sizes: { identity: 22, timeline: 50, context: 28 },
    collapsed: { identity: false, timeline: false, context: false },
};

function loadInitialVizMode(): DashboardVizMode {
    if (typeof localStorage === 'undefined') return 'force';
    try {
        const raw = localStorage.getItem('dashboard-state-v1');
        if (raw) {
            const parsed = JSON.parse(raw) as { vizMode?: string };
            if (parsed.vizMode === 'fan' || parsed.vizMode === 'pedigree') return parsed.vizMode;
        }
    } catch { /* ignore */ }
    return 'force';
}

const NAV_COLLAPSED_KEY = 'nav-collapsed-v1';

/** The desktop rail's collapsed state, kept across reloads (SPECIFICATION.md §6.2.2). */
function loadNavCollapsed(): boolean {
    try {
        return typeof localStorage !== 'undefined' && localStorage?.getItem(NAV_COLLAPSED_KEY) === 'true';
    } catch {
        return false;
    }
}

function saveNavCollapsed(collapsed: boolean) {
    try {
        localStorage?.setItem(NAV_COLLAPSED_KEY, String(collapsed));
    } catch { /* not kept: storage unavailable */ }
}

interface UIState {
    /** The desktop rail shows icons only (the tablet rail always does). */
    navCollapsed: boolean;
    /** The phone's navigation drawer is open. */
    navDrawerOpen: boolean;
    searchOpen: boolean;
    theme: 'dark' | 'light';
    storiesFeedFilter: string;
    storiesFeedSortKey: StoriesSortKey;
    storiesFeedSortOrder: 'asc' | 'desc';
    dashboardVizMode: DashboardVizMode;
    /** Kept while moving between people, for the session only (not in localStorage). */
    personPanels: PersonPanelsState;
    toggleNavCollapsed: () => void;
    setNavDrawerOpen: (open: boolean) => void;
    setSearchOpen: (open: boolean) => void;
    toggleTheme: () => void;
    setStoriesFeed: (filter: string, sortKey: StoriesSortKey, sortOrder: 'asc' | 'desc') => void;
    setDashboardVizMode: (mode: DashboardVizMode) => void;
    setPersonPanels: (panels: PersonPanelsState) => void;
}

export const useUIStore = create<UIState>((set) => ({
    storiesFeedFilter: '',
    storiesFeedSortKey: 'date',
    storiesFeedSortOrder: 'desc',
    setStoriesFeed: (filter, sortKey, sortOrder) => set({ storiesFeedFilter: filter, storiesFeedSortKey: sortKey, storiesFeedSortOrder: sortOrder }),
    navCollapsed: loadNavCollapsed(),
    navDrawerOpen: false,
    searchOpen: false,
    theme: typeof document !== 'undefined' && document.documentElement.classList.contains('dark') ? 'dark' : 'light',
    toggleNavCollapsed: () => set((state) => {
        saveNavCollapsed(!state.navCollapsed);
        return { navCollapsed: !state.navCollapsed };
    }),
    setNavDrawerOpen: (open) => set({ navDrawerOpen: open }),
    setSearchOpen: (open) => set({ searchOpen: open }),
    toggleTheme: () => set((state) => {
        const newTheme = state.theme === 'dark' ? 'light' : 'dark';
        document.documentElement.classList.toggle('dark', newTheme === 'dark');
        localStorage.setItem('theme', newTheme);
        return { theme: newTheme };
    }),
    dashboardVizMode: loadInitialVizMode(),
    setDashboardVizMode: (mode) => set({ dashboardVizMode: mode }),
    personPanels: DEFAULT_PERSON_PANELS,
    setPersonPanels: (panels) => set({ personPanels: panels }),
}));
