import { describe, it, expect } from 'vitest';
import { PALETTE_COMMANDS, paletteCommands, matchesQuery, actionsReady, type PaletteCommandId } from './paletteCommands';
import { permissionsFor, type Permissions } from '@/shared/api/auth';

const admin = permissionsFor({ authEnabled: true, username: 'a', role: 'admin' });
const editor = permissionsFor({ authEnabled: true, username: 'e', role: 'editor' });
const viewer = permissionsFor({ authEnabled: true, username: 'v', role: 'viewer' });
const guest = permissionsFor({ authEnabled: true, username: null, role: null, guestAccess: true });

const ids = (perms: Permissions, query = '', hasFocalPerson = false): PaletteCommandId[] =>
    paletteCommands(perms, { hasFocalPerson }, query).map(c => c.id);

const WRITES: PaletteCommandId[] = ['create-person', 'import-gedcom', 'create-snapshot', 'force-rebuild'];

describe('paletteCommands (SPECIFICATION.md §6.4)', () => {
    it('lists every §6.4 command, in order, for an admin', () => {
        expect(ids(admin, '', true)).toEqual([
            'create-person', 'import-gedcom', 'export-gedcom', 'switch-theme', 'create-snapshot',
            'force-rebuild', 'view-map', 'focal-on-map', 'view-assets',
        ]);
    });

    it('gives an editor everything but the admin command', () => {
        expect(ids(editor)).toEqual([
            'create-person', 'import-gedcom', 'export-gedcom', 'switch-theme', 'create-snapshot',
            'view-map', 'view-assets',
        ]);
    });

    it('gives a viewer no command that writes', () => {
        expect(ids(viewer)).toEqual(['export-gedcom', 'switch-theme', 'view-map', 'view-assets']);
    });

    it('gives a guest no command that writes or exports', () => {
        expect(ids(guest)).toEqual(['switch-theme', 'view-map', 'view-assets']);
        for (const id of [...WRITES, 'export-gedcom'] as const) expect(ids(guest)).not.toContain(id);
    });

    it('shows everything when auth is off or the session is unknown', () => {
        expect(ids(permissionsFor(undefined))).toEqual(ids(admin));
        expect(ids(permissionsFor({ authEnabled: false, username: null, role: 'admin' }))).toEqual(ids(admin));
    });

    it('offers the focal lineage only while a focal person is set', () => {
        expect(ids(viewer, '', false)).not.toContain('focal-on-map');
        expect(ids(viewer, '', true)).toContain('focal-on-map');
    });

    it('has a unique id and label for each command', () => {
        expect(new Set(PALETTE_COMMANDS.map(c => c.id)).size).toBe(PALETTE_COMMANDS.length);
        expect(new Set(PALETTE_COMMANDS.map(c => c.label)).size).toBe(PALETTE_COMMANDS.length);
    });
});

describe('query filtering', () => {
    it('keeps every allowed command for an empty or blank query', () => {
        expect(ids(admin, '   ')).toEqual(ids(admin, ''));
    });

    it('matches the label case-insensitively', () => {
        expect(ids(admin, 'gedcom')).toEqual(['import-gedcom', 'export-gedcom']);
        expect(ids(admin, 'THEME')).toEqual(['switch-theme']);
    });

    it('matches keywords', () => {
        expect(ids(admin, 'dark')).toEqual(['switch-theme']);
        expect(ids(admin, 'photos')).toEqual(['view-assets']);
    });

    it('needs every word of the query, in any order', () => {
        expect(ids(admin, 'person create')).toEqual(['create-person']);
        expect(ids(admin, 'create snap')).toEqual(['create-snapshot']);
        expect(ids(admin, 'create nothing-like-this')).toEqual([]);
    });

    it('still applies the role gates', () => {
        expect(ids(viewer, 'gedcom')).toEqual(['export-gedcom']);
        expect(ids(editor, 'rebuild')).toEqual([]);
        expect(ids(admin, 'rebuild')).toEqual(['force-rebuild']);
    });

    it('matches nothing for a search that is not about commands', () => {
        expect(ids(admin, 'Johann Example')).toEqual([]);
    });

    it('matchesQuery checks one command', () => {
        const map = PALETTE_COMMANDS.find(c => c.id === 'view-map')!;
        expect(matchesQuery(map, 'map')).toBe(true);
        expect(matchesQuery(map, ' VIEW  ma ')).toBe(true);
        expect(matchesQuery(map, 'assets')).toBe(false);
    });
});

describe('actionsReady: when the Actions group may show', () => {
    it('shows at once for an empty query', () => {
        expect(actionsReady({ query: '', debouncedQuery: '', searching: false })).toBe(true);
        expect(actionsReady({ query: '', debouncedQuery: 'add', searching: true })).toBe(true);
    });

    it('waits while the typed query has not reached the search yet (Enter must not run a command)', () => {
        expect(actionsReady({ query: 'add', debouncedQuery: '', searching: false })).toBe(false);
        expect(actionsReady({ query: 'add', debouncedQuery: 'ad', searching: false })).toBe(false);
    });

    it('waits while the search for the typed query is loading', () => {
        expect(actionsReady({ query: 'add', debouncedQuery: 'add', searching: true })).toBe(false);
    });

    it('shows with the results once they have arrived', () => {
        expect(actionsReady({ query: 'add', debouncedQuery: 'add', searching: false })).toBe(true);
    });
});
