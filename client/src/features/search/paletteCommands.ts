import type { Permissions } from '@/shared/api/auth';

/**
 * The Command Palette's commands (SPECIFICATION.md §6.4): which roles see each one, and
 * which match the typed query. Pure, so the gating and matching are unit-tested; the
 * palette maps each id to its action.
 */
export type PaletteCommandId =
    | 'create-person'
    | 'import-gedcom'
    | 'export-gedcom'
    | 'switch-theme'
    | 'create-snapshot'
    | 'force-rebuild'
    | 'view-map'
    | 'focal-on-map'
    | 'view-assets';

/** Who may use a command: everyone (guests too), signed-in roles (not guests), editors and admins, or admins. */
export type CommandAudience = 'everyone' | 'signed-in' | 'editor' | 'admin';

export interface PaletteCommand {
    id: PaletteCommandId;
    label: string;
    /** Other words that find it, beside the label's own. */
    keywords: readonly string[];
    audience: CommandAudience;
    /** Offered only while a focal person is set. */
    needsFocalPerson?: boolean;
}

export const PALETTE_COMMANDS: readonly PaletteCommand[] = [
    { id: 'create-person', label: 'Create Person', keywords: ['new', 'add', 'people'], audience: 'editor' },
    { id: 'import-gedcom', label: 'Import GEDCOM', keywords: ['upload', 'ged', 'data', 'settings'], audience: 'editor' },
    { id: 'export-gedcom', label: 'Export GEDCOM', keywords: ['download', 'ged', 'data'], audience: 'signed-in' },
    { id: 'switch-theme', label: 'Switch Theme', keywords: ['dark', 'light', 'mode', 'appearance'], audience: 'everyone' },
    { id: 'create-snapshot', label: 'Create Snapshot', keywords: ['new', 'tag', 'git', 'history'], audience: 'editor' },
    { id: 'force-rebuild', label: 'Force Rebuild', keywords: ['cache', 'hydrate', 'reindex', 'system'], audience: 'admin' },
    { id: 'view-map', label: 'View Map', keywords: ['places', 'geography'], audience: 'everyone' },
    {
        id: 'focal-on-map', label: 'Show focal lineage on Map', keywords: ['lineage', 'ancestors', 'focal'],
        audience: 'everyone', needsFocalPerson: true,
    },
    { id: 'view-assets', label: 'View Assets', keywords: ['photos', 'media', 'files', 'documents'], audience: 'everyone' },
];

function allowed(audience: CommandAudience, perms: Permissions): boolean {
    switch (audience) {
        case 'everyone': return true;
        case 'signed-in': return perms.canExport;
        case 'editor': return perms.canEdit;
        case 'admin': return perms.isAdmin;
    }
}

/** Case-insensitive: every whitespace-separated word of the query is in the label or a keyword. */
export function matchesQuery(command: PaletteCommand, query: string): boolean {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    const haystack = [command.label, ...command.keywords].map(s => s.toLowerCase());
    return words.every(word => haystack.some(text => text.includes(word)));
}

/** The commands to show, in §6.4 order, for these permissions and this query. */
export function paletteCommands(
    perms: Permissions,
    context: { hasFocalPerson: boolean },
    query: string,
): PaletteCommand[] {
    return PALETTE_COMMANDS.filter(command =>
        allowed(command.audience, perms)
        && (!command.needsFocalPerson || context.hasFocalPerson)
        && matchesQuery(command, query));
}

/**
 * Whether the Actions group may show: at once for an empty query, otherwise only once the
 * search has caught up with what is typed (past the debounce and loaded), so actions and
 * results appear together and an Enter typed before then runs nothing.
 */
export function actionsReady(state: { query: string; debouncedQuery: string; searching: boolean }): boolean {
    if (!state.query) return true;
    return state.debouncedQuery === state.query && !state.searching;
}
