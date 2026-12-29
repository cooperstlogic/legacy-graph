// src/core/GraphLogic.ts
import Graph from 'graphology';
import { Person } from '../schemas/PersonSchema';
import { canBeSame, pair } from './coupleEvents';
import { partnersOf } from './partnerIndex';

export function getSiblings(graph: Graph, personId: string): string[] {
    if (!graph.hasNode(personId)) return [];
    const siblings = new Set<string>();

    // 1. Find Parents (Outgoing neighbors where edge type is 'child_of')
    const parents = graph.outNeighbors(personId).filter(n => {
        // Fix: Use findOutEdge to handle MultiGraph ambiguity
        return graph.findOutEdge(personId, n, (key, attr) => attr.type === 'child_of');
    });

    parents.forEach(p => {
        // 2. Find Children of Parents (Incoming neighbors where edge type is 'child_of')
        const children = graph.inNeighbors(p).filter(child => {
            return graph.findOutEdge(child, p, (key, attr) => attr.type === 'child_of');
        });

        children.forEach(child => {
            if (child !== personId) siblings.add(child);
        });
    });

    return Array.from(siblings);
}

type CoupleEvent = Extract<Person['events'][number], { type: 'marriage' | 'divorce' }>;

export interface Spouse {
    id: string;
    status: 'married' | 'divorced' | 'widowed';
    /** Date of the latest dated marriage, or null. */
    sortDate: string | null;
}

/** A person's marriage and divorce events that name `partnerId`. */
function eventsNaming(graph: Graph, personId: string, partnerId: string): CoupleEvent[] {
    return (graph.getNodeAttribute(personId, 'data') as Person).events.filter((e): e is CoupleEvent =>
        (e.type === 'marriage' || e.type === 'divorce') && e.partner_id === partnerId);
}

const hasDied = (graph: Graph, id: string) =>
    (graph.getNodeAttribute(id, 'data') as Person).events.some(e => e.type === 'death');

/** The other person's copy of a marriage: as a save pairs them (§5.5), else the only one that can be it. */
function copyOf(marriage: CoupleEvent, own: CoupleEvent[], others: CoupleEvent[]): CoupleEvent | undefined {
    const pairs = pair(own, others);
    const id = pairs.get(marriage.id);
    if (id) return others.find(e => e.id === id);
    const paired = new Set(pairs.values());
    const candidates = others.filter(e => !paired.has(e.id) && canBeSame(e, marriage));
    return candidates.length === 1 ? candidates[0] : undefined;
}

/**
 * How two people's marriage stands, from the events of both (§4.1 Couples), or null when
 * neither has a marriage with the other.
 */
function coupleStatus(graph: Graph, a: string, b: string): Spouse['status'] | null {
    // An undated marriage came before the couple's dated divorce; an undated divorce ended it all
    const when = (e: CoupleEvent) => e.sort_date ?? (e.type === 'marriage' ? '' : '9999-12-31');
    const [ofA, ofB] = [eventsNaming(graph, a, b), eventsNaming(graph, b, a)];
    const events = [...ofA, ...ofB];
    const [marriagesA, marriagesB] = [ofA, ofB].map(list => list.filter(e => e.type === 'marriage'));
    const marriages = [...marriagesA, ...marriagesB];
    if (marriages.length === 0) return null;
    const last = marriages.map(when).sort().at(-1)!;
    if (events.some(e => e.type === 'divorce' && when(e) >= last)) return 'divorced';
    // Both copies of the last marriage: one may say more than the other, also with a less exact date
    const copies = (own: CoupleEvent[], others: CoupleEvent[]) =>
        own.filter(e => when(e) === last).flatMap(e => [e, copyOf(e, own, others) ?? e]);
    const said = [...copies(marriagesA, marriagesB), ...copies(marriagesB, marriagesA)]
        .map(e => (e.type === 'marriage' ? e.status : undefined));
    if (said.includes('divorced')) return 'divorced';
    if (said.includes('widowed') || hasDied(graph, a) || hasDied(graph, b)) return 'widowed';
    return 'married';
}

/**
 * Everyone a person was married to, by date of marriage (undated first), and how each
 * marriage stands. The one rule behind `_computed`, the graph's edges and the family count.
 */
export function getAllSpouses(graph: Graph, personId: string): Spouse[] {
    if (!graph.hasNode(personId) || graph.getNodeAttribute(personId, 'type') !== 'person') return [];
    const spouses: Spouse[] = [];
    for (const id of partnersOf(graph, personId)) {
        const status = coupleStatus(graph, personId, id);
        if (!status) continue;
        const dates = [...eventsNaming(graph, personId, id), ...eventsNaming(graph, id, personId)]
            .flatMap(e => e.type === 'marriage' && e.sort_date ? [e.sort_date] : []).sort();
        spouses.push({ id, status, sortDate: dates.at(-1) ?? null });
    }
    return spouses.sort((x, y) => (x.sortDate ?? '').localeCompare(y.sortDate ?? ''));
}

/** The partner of a person's latest marriage that didn't end in divorce. */
export function getCurrentSpouse(graph: Graph, personId: string): { partnerId: string; status: Spouse['status'] } | null {
    const spouse = getAllSpouses(graph, personId).filter(s => s.status !== 'divorced').at(-1);
    return spouse ? { partnerId: spouse.id, status: spouse.status } : null;
}

/**
 * Compute children of a person (reverse lookup: find all nodes with child_of edges TO this person).
 */
export function getChildren(graph: Graph, personId: string): string[] {
    if (!graph.hasNode(personId)) return [];
    return graph.inNeighbors(personId).filter(child => {
        const nodeAttr = graph.getNodeAttributes(child);
        if (nodeAttr.type !== 'person') return false;
        return graph.findOutEdge(child, personId, (_key, attr) => attr.type === 'child_of');
    });
}

/**
 * Compute all derived relationships for a single node and store them
 * as a volatile `_computed` attribute. Returns null for non-person nodes.
 *
 * Structure:
 *   _computed: {
 *     currentSpouse: { id, status } | null,
 *     siblings: string[],
 *     children: string[],
 *     allSpouses: Array<{ id, status, sortDate }>
 *   }
 */
export function computeRelationships(graph: Graph, nodeId: string): void {
    if (!graph.hasNode(nodeId)) return;
    const nodeAttr = graph.getNodeAttributes(nodeId);
    if (nodeAttr.type !== 'person') {
        graph.setNodeAttribute(nodeId, '_computed', null);
        return;
    }

    const spouse = getCurrentSpouse(graph, nodeId);
    const currentSpouse = spouse
        ? { id: spouse.partnerId, status: spouse.status }
        : null;

    const siblings = getSiblings(graph, nodeId);
    const children = getChildren(graph, nodeId);
    const allSpouses = getAllSpouses(graph, nodeId);

    graph.setNodeAttribute(nodeId, '_computed', {
        currentSpouse,
        siblings,
        children,
        allSpouses
    });
}

/**
 * Compute _computed for ALL person nodes in the graph.
 * Called at the end of hydration.
 */
export function computeAllRelationships(graph: Graph): void {
    graph.forEachNode((nodeId, attributes) => {
        if (attributes.type === 'person') {
            computeRelationships(graph, nodeId);
        }
    });
}

/**
 * Invalidate and recompute _computed for a node AND all its immediate neighbors,
 * plus any siblings (2 hops away through shared parents). Called after hot-patch changes.
 *
 * Siblings are not direct graph neighbors but their _computed.siblings lists change
 * whenever a node gains or loses a parent edge.
 */
export function invalidateComputed(graph: Graph, nodeId: string): void {
    if (!graph.hasNode(nodeId)) return;

    // Partners are not graph neighbours. Those of before the change are in the old `_computed`
    const formerPartners = ((graph.getNodeAttribute(nodeId, '_computed')?.allSpouses ?? []) as Spouse[]).map(s => s.id);

    // Recompute for the changed node
    computeRelationships(graph, nodeId);

    // Recompute for partners and all immediate neighbors (parents, children)
    const neighbors = new Set<string>([...partnersOf(graph, nodeId), ...formerPartners].filter(id => graph.hasNode(id)));
    graph.forEachNeighbor(nodeId, (neighbor) => {
        neighbors.add(neighbor);
    });

    for (const neighbor of neighbors) {
        if (graph.getNodeAttributes(neighbor).type === 'person') {
            computeRelationships(graph, neighbor);
        }
    }

    // Recompute siblings: when parent edges change, existing siblings' _computed.siblings
    // must also update (they gain or lose nodeId as a sibling). Siblings are 2 hops away
    // (nodeId → parent → sibling) and therefore not in the neighbors set above.
    const siblings = getSiblings(graph, nodeId);
    for (const sibling of siblings) {
        if (!neighbors.has(sibling) && graph.hasNode(sibling) &&
            graph.getNodeAttributes(sibling).type === 'person') {
            computeRelationships(graph, sibling);
        }
    }
}

/** Take a person out of the graph and recompute everyone who was linked to them. */
export function dropPersonNode(graph: Graph, nodeId: string): void {
    const linked = new Set([...graph.neighbors(nodeId), ...partnersOf(graph, nodeId)]);
    graph.dropNode(nodeId);
    for (const id of linked) {
        if (graph.hasNode(id) && graph.getNodeAttribute(id, 'type') === 'person') invalidateComputed(graph, id);
    }
}

/** Compute the full lineage of a person: self + direct ancestors + direct descendants,
 *  plus spouses of everyone in that set (on by default). Siblings, cousins, and other
 *  collaterals are intentionally excluded. Safe against cycles (malformed data).
 *  People in `exclude` (private people, for a guest) are neither included nor walked
 *  through, so nobody reachable only through them is included either. */
export function getLineage(
    graph: Graph,
    personId: string,
    opts: { includeSpouses?: boolean; exclude?: ReadonlySet<string> } = {},
): Set<string> {
    const excluded = (id: string) => opts.exclude?.has(id) === true;
    const result = new Set<string>();
    if (!graph.hasNode(personId)) return result;
    const attr = graph.getNodeAttributes(personId);
    if (attr.type !== 'person') return result;

    const includeSpouses = opts.includeSpouses !== false;
    result.add(personId);

    // Ancestors: follow out-edges typed 'child_of' upward.
    const ancQueue = [personId];
    while (ancQueue.length > 0) {
        const id = ancQueue.shift()!;
        graph.forEachOutNeighbor(id, (parent) => {
            if (!excluded(parent) && graph.findOutEdge(id, parent, (_k, a) => a.type === 'child_of') && !result.has(parent)) {
                if (graph.getNodeAttributes(parent).type === 'person') {
                    result.add(parent);
                    ancQueue.push(parent);
                }
            }
        });
    }

    // Descendants: follow in-edges typed 'child_of' downward.
    const descQueue = [personId];
    while (descQueue.length > 0) {
        const id = descQueue.shift()!;
        graph.forEachInNeighbor(id, (child) => {
            if (!excluded(child) && graph.findOutEdge(child, id, (_k, a) => a.type === 'child_of') && !result.has(child)) {
                if (graph.getNodeAttributes(child).type === 'person') {
                    result.add(child);
                    descQueue.push(child);
                }
            }
        });
    }

    if (includeSpouses) {
        for (const id of Array.from(result)) {
            for (const spouse of getAllSpouses(graph, id)) {
                if (!excluded(spouse.id) && graph.hasNode(spouse.id) && graph.getNodeAttributes(spouse.id).type === 'person') {
                    result.add(spouse.id);
                }
            }
        }
    }

    return result;
}

export function getAggregatedAssets(graph: Graph, personId: string): string[] {
    if (!graph.hasNode(personId)) return [];
    const assets = new Set<string>();
    const node = graph.getNodeAttributes(personId);
    const data = node.data as Person;

    // 1. Direct Assets
    data.assets.forEach(a => assets.add(a));

    // 2. Event Assets
    data.events.forEach(e => {
        e.assets.forEach(a => assets.add(a));
    });

    // 3. Story Assets (Transitive)
    // Find neighbors who MENTION this person
    const stories = graph.inNeighbors(personId).filter(n => {
        // Fix: Use findOutEdge to find specific 'mentions' edge
        return graph.findOutEdge(n, personId, (key, attr) => attr.type === 'mentions');
    });

    stories.forEach(storyId => {
        const storyNode = graph.getNodeAttributes(storyId);
        const storyData = storyNode.data;
        // Access strict metadata schema
        if (storyData.metadata && storyData.metadata.assets) {
            storyData.metadata.assets.forEach((a: string) => assets.add(a));
        }
    });

    return Array.from(assets);
}