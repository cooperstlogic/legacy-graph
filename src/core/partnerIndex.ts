// src/core/partnerIndex.ts — who names whom as a partner (SPECIFICATION.md §4.1 Couples)
//
// Partners have no edge in the graph, and a marriage may be in only one of the two files, so
// finding everyone who names a person would mean reading every person. The index follows the
// graph's own events, so it can't go stale whichever way a person is changed.
import type Graph from 'graphology';
import type { Attributes } from 'graphology-types';

interface PartnerIndex {
    /** Person → the people their marriage and divorce events name. */
    names: Map<string, Set<string>>;
    /** Person → the people whose events name them. */
    namedBy: Map<string, Set<string>>;
}

const indexes = new WeakMap<Graph, PartnerIndex>();

function namedPartners(id: string, attributes: Attributes): Set<string> {
    const partners = new Set<string>();
    if (attributes.type !== 'person') return partners;
    for (const event of (attributes.data?.events ?? []) as Array<{ type: string; partner_id?: string }>) {
        if ((event.type === 'marriage' || event.type === 'divorce') && event.partner_id && event.partner_id !== id) {
            partners.add(event.partner_id);
        }
    }
    return partners;
}

function setPartners(index: PartnerIndex, id: string, partners: Set<string>): void {
    for (const old of index.names.get(id) ?? []) {
        if (partners.has(old)) continue;
        const others = index.namedBy.get(old);
        others?.delete(id);
        if (others?.size === 0) index.namedBy.delete(old);
    }
    for (const partner of partners) {
        const others = index.namedBy.get(partner);
        if (others) others.add(id); else index.namedBy.set(partner, new Set([id]));
    }
    if (partners.size > 0) index.names.set(id, partners); else index.names.delete(id);
}

function indexOf(graph: Graph): PartnerIndex {
    const existing = indexes.get(graph);
    if (existing) return existing;
    const index: PartnerIndex = { names: new Map(), namedBy: new Map() };
    graph.forEachNode((id, attributes) => setPartners(index, id, namedPartners(id, attributes)));
    graph.on('nodeAdded', ({ key, attributes }) => setPartners(index, key, namedPartners(key, attributes)));
    graph.on('nodeDropped', ({ key }) => setPartners(index, key, new Set()));
    graph.on('cleared', () => { index.names.clear(); index.namedBy.clear(); });
    graph.on('nodeAttributesUpdated', (update) => {
        // `_computed` is set far more often than the person changes
        if (update.type === 'set' && update.name !== 'data') return;
        setPartners(index, update.key, namedPartners(update.key, update.attributes));
    });
    indexes.set(graph, index);
    return index;
}

/** Everyone in the graph who shares a marriage or divorce event with a person, whoever has the event. */
export function partnersOf(graph: Graph, id: string): string[] {
    const index = indexOf(graph);
    return [...new Set([...index.names.get(id) ?? [], ...index.namedBy.get(id) ?? []])]
        .filter(partner => graph.hasNode(partner) && graph.getNodeAttribute(partner, 'type') === 'person');
}
