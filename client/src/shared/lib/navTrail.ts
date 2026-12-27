/**
 * The pages behind this one in the tab's history, for the back link (SPECIFICATION.md §6.2.2):
 * the browser can go back, but doesn't say where to. Kept in sessionStorage, because phones
 * reload pages they dropped in the background; the entries of a history the app no longer knows
 * (an address typed in, a duplicated tab gone elsewhere) are recognized by their key and dropped.
 */
interface TrailEntry { key: string; href: string; pathname: string; title?: string }

/** What the router's history says about where it is. */
export interface TrailLocation { href: string; pathname: string; state: { __TSR_index: number; __TSR_key?: string } }

const TRAIL_KEY = 'nav-trail-v1';

function load(): (TrailEntry | null)[] {
    try {
        const entries: unknown = JSON.parse(sessionStorage.getItem(TRAIL_KEY) ?? '[]');
        return Array.isArray(entries) ? entries as (TrailEntry | null)[] : [];
    } catch {
        return [];
    }
}

let trail: (TrailEntry | null)[] = load();

function save() {
    try { sessionStorage.setItem(TRAIL_KEY, JSON.stringify(trail)); } catch { /* not kept: storage unavailable */ }
}

/** The page the app starts on: keeps what is known of the history only if it is this one. */
export function startTrail(location: TrailLocation) {
    const { __TSR_index: index, __TSR_key: key } = location.state;
    if (!key || trail[index]?.key !== key) trail = [];
    recordLocation(location, 'START');
}

/** As the router gives it to pages: the history has it encoded. */
function decoded(pathname: string) {
    try { return decodeURI(pathname); } catch { return pathname; }
}

/** Every navigation. A new page replaces those that were ahead. */
export function recordLocation({ href, pathname: encoded, state }: TrailLocation, action: string) {
    const pathname = decoded(encoded);
    const index = state.__TSR_index;
    if (action === 'PUSH') trail = trail.slice(0, index);
    const known = trail[index];
    trail[index] = { key: state.__TSR_key ?? '', href, pathname, title: known?.pathname === pathname ? known.title : undefined };
    save();
}

/** The title of the page at this place in the history, which back links to it show. */
export function nameLocation(index: number, pathname: string, title: string) {
    const entry = trail[index];
    if (entry?.pathname !== pathname || entry.title === title) return;
    entry.title = title;
    save();
}

/** The last page before this one, and how many steps back it is. Not the same page in another
 *  state (a story being edited), nor the form of a new story, which was left by saving it. */
export function previousPage(index: number, pathname: string): { href: string; title: string; steps: number } | null {
    for (let i = index - 1; i >= 0; i--) {
        const entry = trail[i];
        if (!entry?.title) return null;
        if (entry.pathname !== pathname && entry.pathname !== '/stories/new') return { href: entry.href, title: entry.title, steps: index - i };
    }
    return null;
}

/** Signing out: names of people don't stay behind. */
export function clearTrail() {
    trail = [];
    try { sessionStorage.removeItem(TRAIL_KEY); } catch { /* storage unavailable */ }
}
