// Couples (SPECIFICATION.md §4.1): who is married to whom, from both partners' events.
import { describe, it, expect, beforeEach } from 'vitest';
import Graph from 'graphology';
import {
    computeAllRelationships, dropPersonNode, getAllSpouses, getCurrentSpouse, invalidateComputed,
} from '../../src/core/GraphLogic';
import { dropImpossibleParents } from '../../src/core/personLinks';
import type { Person } from '../../src/schemas/PersonSchema';

type Ev = Record<string, unknown>;
const marriage = (partner_id: string, year?: number, more: Ev = {}): Ev => ({
    id: `m-${partner_id}-${year ?? 'undated'}`, type: 'marriage', partner_id, status: 'married', assets: [],
    date: year ? String(year) : '', sort_date: year ? `${year}-01-01` : null, ...more,
});
const divorce = (partner_id: string, year?: number): Ev => ({ ...marriage(partner_id, year), id: `d-${partner_id}-${year}`, type: 'divorce', status: undefined });
const death = (year: number): Ev => ({ id: 'death', type: 'death', date: String(year), sort_date: `${year}-01-01`, assets: [] });

describe('couples', () => {
    let graph: Graph;
    const put = (id: string, events: Ev[] = []) => {
        const data = { id, names: [{ first: id, last: 'Test' }], sex: 'U', relationships: { parents: [] }, events, assets: [], tags: [] } as unknown as Person;
        if (graph.hasNode(id)) graph.setNodeAttribute(id, 'data', data);
        else graph.addNode(id, { type: 'person', data });
    };
    const statuses = (id: string) => getAllSpouses(graph, id).map(s => `${s.id}:${s.status}`);

    beforeEach(() => { graph = new Graph({ multi: true, type: 'directed' }); });

    it('counts a marriage only one of the two has', () => {
        put('A', [marriage('B', 1900)]);
        put('B');
        expect(statuses('A')).toEqual(['B:married']);
        expect(statuses('B')).toEqual(['A:married']);
        expect(getCurrentSpouse(graph, 'B')).toEqual({ partnerId: 'A', status: 'married' });
    });

    it.each(['divorced', 'widowed'])('takes a marriage\'s own status "%s", whoever has it', (status) => {
        put('A', [marriage('B', 1900, { status })]);
        put('B', [marriage('A', 1900)]);
        expect(statuses('A')).toEqual([`B:${status}`]);
        expect(statuses('B')).toEqual([`A:${status}`]);
    });

    it.each(['divorced', 'widowed'])('takes "%s" from either copy when their dates differ', (status) => {
        const exact = { date: '5 May 1900', sort_date: '1900-05-05' };
        put('A', [marriage('B', 1900, { status })]);
        put('B', [marriage('A', 1900, exact)]);
        put('C', [marriage('D', undefined, { id: 'c', status })]);
        put('D', [marriage('C', 1900, { id: 'd' })]);
        expect(statuses('A')).toEqual([`B:${status}`]);
        expect(statuses('B')).toEqual([`A:${status}`]);
        expect(statuses('C')).toEqual([`D:${status}`]);
        expect(statuses('D')).toEqual([`C:${status}`]);
    });

    it('finds the last marriage\'s other copy among several, and leaves an earlier marriage\'s status out', () => {
        const last = { id: 'last', date: '5 May 1920', sort_date: '1920-05-05' };
        put('A', [marriage('B', 1900), marriage('B', 1920, { status: 'divorced' })]);
        put('B', [marriage('A', 1920, last)]);
        expect(statuses('A')).toEqual(['B:divorced']);
        put('A', [marriage('B', 1900, { status: 'divorced' }), marriage('B', 1920)]);
        expect(statuses('A')).toEqual(['B:married']);
        put('A', [marriage('B', 1900, { status: 'divorced' })]);
        expect(statuses('A')).toEqual(['B:married']);
    });

    it('is divorced after a divorce, and married again after another marriage', () => {
        put('A', [marriage('B', 1900), divorce('B', 1910)]);
        put('B');
        expect(statuses('B')).toEqual(['A:divorced']);
        expect(getCurrentSpouse(graph, 'B')).toBeNull();
        put('B', [marriage('A', 1920)]);
        expect(statuses('A')).toEqual(['B:married']);
        expect(getAllSpouses(graph, 'A')[0].sortDate).toBe('1920-01-01');
    });

    it('puts an undated marriage before the divorce, and an undated divorce last', () => {
        put('A', [marriage('B'), divorce('B', 1910)]);
        put('B');
        put('C', [marriage('D', 1900), divorce('D')]);
        put('D');
        expect(statuses('A')).toEqual(['B:divorced']);
        expect(statuses('D')).toEqual(['C:divorced']);
    });

    it('is widowed when either has died, but stays divorced', () => {
        put('A', [marriage('B', 1900)]);
        put('B', [death(1950)]);
        put('C', [marriage('D', 1900), divorce('D', 1910)]);
        put('D', [death(1950)]);
        expect(statuses('A')).toEqual(['B:widowed']);
        expect(statuses('B')).toEqual(['A:widowed']);
        expect(statuses('C')).toEqual(['D:divorced']);
    });

    it('current spouse: the latest marriage, undated ones counting as earliest', () => {
        put('A', [marriage('B'), marriage('C', 1900)]);
        put('B');
        put('C');
        expect(getCurrentSpouse(graph, 'A')?.partnerId).toBe('C');
        expect(statuses('A')).toEqual(['B:married', 'C:married']);
    });

    it('leaves out missing partners, and a person married to themself', () => {
        put('A', [marriage('GONE', 1900), marriage('A', 1901)]);
        expect(statuses('A')).toEqual([]);
        expect(getCurrentSpouse(graph, 'A')).toBeNull();
    });

    it('updates the partner at once: death, a removed marriage, a deleted person', () => {
        const computed = (id: string) => graph.getNodeAttribute(id, '_computed').allSpouses.map((s: { id: string; status: string }) => `${s.id}:${s.status}`);
        put('A', [marriage('B', 1900)]);
        put('B');
        computeAllRelationships(graph);
        put('B', [death(1950)]);
        invalidateComputed(graph, 'B');
        expect(computed('A')).toEqual(['B:widowed']);
        put('A', []);
        invalidateComputed(graph, 'A');
        expect(computed('B')).toEqual([]);
        put('A', [marriage('B', 1900)]);
        invalidateComputed(graph, 'A');
        expect(computed('B')).toEqual(['A:widowed']);
        dropPersonNode(graph, 'A');
        expect(computed('B')).toEqual([]);
        // Coming back
        put('A', [marriage('B', 1900)]);
        invalidateComputed(graph, 'A');
        expect(computed('B')).toEqual(['A:widowed']);
        // The rest of the graph is emptied for a rebuild
        graph.clear();
        put('B');
        expect(statuses('B')).toEqual([]);
    });
});

describe('dropImpossibleParents', () => {
    it('drops a person as their own parent and repeats (the first entry stays)', () => {
        const person = { id: 'N_a', relationships: { parents: [
            { id: 'N_a', type: 'biological' }, { id: 'N_b', type: 'adopted' }, { id: 'N_b', type: 'biological' },
        ] } } as unknown as Person;
        expect(dropImpossibleParents(person).relationships.parents).toEqual([{ id: 'N_b', type: 'adopted' }]);
    });
});
