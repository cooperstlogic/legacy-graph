// src/core/privacy.ts — what guests may see (SPECIFICATION.md §6.14 Private Mode & Guest Mode)
//
// Signed-in users (and everyone when auth is off) see everything. A guest (guest access on,
// no session cookie) never sees a private person or story: they are left out of lists, a
// direct request is a 404, and every reference to a private person in what is shown
// becomes the placeholder id `N_private` ("Private Individual" in the client). Files linked
// to a private person or story are hidden too.
import type { FastifyRequest } from 'fastify';
import type Graph from 'graphology';
import type { SlimPerson } from '../schemas/PersonSchema';
import { inlineAssetNames } from './assetRefs';
import { replaceMentions } from './mentions';
import { isCoupleEvent } from './coupleEvents';

export const PRIVATE_PERSON_ID = 'N_private';
export const PRIVATE_PERSON_NAME = 'Private Individual';

/** Mark a request as a guest's (the auth guard does, for a guest route without a session). */
export function markGuest(request: FastifyRequest): void {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- request decoration, like `user`
    (request as any).guest = true;
}

/** Whether the request is a guest's: guest access on, no session cookie. */
export function isGuest(request: FastifyRequest): boolean {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- set by markGuest
    return (request as any).guest === true;
}

/** What is private, taken from the graph at the time of the request. */
export interface PrivacyView {
    /** Ids of private people. */
    people: Set<string>;
    /** Story ids (file names without `.md`) of private stories. */
    stories: Set<string>;
    /** Asset file names linked to a private person or private story. */
    files: Set<string>;
    /** Ids of public people with a marriage or divorce whose partner is private or unknown. */
    withPrivatePartner: Set<string>;
    /**
     * Partners named in marriages and divorces who aren't in the graph: deleted, or their file
     * can't be read. They may have been private, so guests see no more of them.
     */
    unknownPartners: Set<string>;
}

function addAll(target: Set<string>, values: unknown): void {
    if (!Array.isArray(values)) return;
    for (const v of values) if (typeof v === 'string') target.add(v);
}

export function privacyView(graph: Graph): PrivacyView {
    const view: PrivacyView = { people: new Set(), stories: new Set(), files: new Set(), withPrivatePartner: new Set(), unknownPartners: new Set() };
    graph.forEachNode((nodeId, attrs) => {
        if (attrs.type === 'person') {
            const person = attrs.data as SlimPerson;
            if (person.private !== true) return;
            view.people.add(nodeId);
            addAll(view.files, person.assets);
            for (const event of person.events ?? []) addAll(view.files, event.assets);
        } else if (attrs.type === 'story') {
            const data = attrs.data as { metadata?: { private?: boolean; assets?: unknown }; content?: string };
            if (data?.metadata?.private !== true) return;
            view.stories.add(nodeId.endsWith('.md') ? nodeId.slice(0, -3) : nodeId);
            addAll(view.files, data.metadata.assets);
            addAll(view.files, inlineAssetNames(data.content ?? ''));
        }
    });
    graph.forEachNode((nodeId, attrs) => {
        if (attrs.type !== 'person' || view.people.has(nodeId)) return;
        for (const event of (attrs.data as SlimPerson).events ?? []) {
            if (isCoupleEvent(event) && !graph.hasNode(event.partner_id)) view.unknownPartners.add(event.partner_id);
            if (!hidesDetails(event, view)) continue;
            view.withPrivatePartner.add(nodeId);
            addAll(view.files, event.assets);
        }
    });
    return view;
}

/**
 * Whether guests see only the type, status and dates of an event: a marriage or divorce is kept the
 * same on both partners (§5.5), so what it says may come from the private one's page.
 */
export function hidesDetails(event: SlimPerson['events'][number], view: Pick<PrivacyView, 'people' | 'unknownPartners'>): boolean {
    return isCoupleEvent(event) && (view.people.has(event.partner_id) || view.unknownPartners.has(event.partner_id));
}

/** The graph engine as `guestPrivacyView` needs it. */
export interface PrivacyViewSource {
    getGraph(): Graph;
    on(event: 'graph-updated', listener: () => void): unknown;
}

const cachedViews = new WeakMap<PrivacyViewSource, PrivacyView>();
const watchedEngines = new WeakSet<PrivacyViewSource>();

/**
 * `privacyView` of the engine's graph, computed once and reused until the graph changes
 * (`graph-updated`), so a guest request (every `/assets/` file included) does not scan the
 * whole graph.
 */
export function guestPrivacyView(engine: PrivacyViewSource): PrivacyView {
    if (!watchedEngines.has(engine)) {
        watchedEngines.add(engine);
        engine.on('graph-updated', () => cachedViews.delete(engine));
    }
    let view = cachedViews.get(engine);
    if (!view) {
        view = privacyView(engine.getGraph());
        cachedViews.set(engine, view);
    }
    return view;
}

/** A person id, or the placeholder when it names a private person. */
export function redactId<T extends string | undefined | null>(id: T, view: PrivacyView): T {
    return (typeof id === 'string' && view.people.has(id) ? PRIVATE_PERSON_ID : id) as T;
}

/** Markdown with `@N_…` / `[[N_…]]` mentions of private people replaced by the placeholder,
 *  including mentions as the editor saves them (`@N\_…`, see `mentions.ts`). */
export function redactMentions(text: string, view: PrivacyView): string {
    return replaceMentions(text, (id, form) => {
        if (!view.people.has(id)) return null;
        return form === 'at' ? `@${PRIVATE_PERSON_ID}` : `[[${PRIVATE_PERSON_ID}]]`;
    });
}

/** File names a guest may see. */
export function visibleFiles(files: readonly string[] | undefined, view: PrivacyView): string[] {
    return (files ?? []).filter(f => !view.files.has(f));
}

/** Person ids a guest may see (private ones and the placeholder dropped). */
export function visiblePeople(ids: readonly string[] | undefined, view: PrivacyView): string[] {
    return (ids ?? []).filter(id => id !== PRIVATE_PERSON_ID && !view.people.has(id));
}

type EventLike = { partner_id?: string; household_id?: string; assets?: string[] } & Record<string, unknown>;

/** An event as a guest sees it. */
export function redactEvent<E extends EventLike>(event: E, view: PrivacyView): E {
    const out: EventLike = { ...event };
    if (hidesDetails(event as unknown as SlimPerson['events'][number], view)) {
        out.partner_id = PRIVATE_PERSON_ID;
        for (const field of ['description', 'location', 'site_name']) delete out[field];
        out.assets = [];
    }
    if (typeof out.partner_id === 'string') out.partner_id = redactId(out.partner_id, view);
    if (typeof out.household_id === 'string') out.household_id = redactId(out.household_id, view);
    if (Array.isArray(out.assets)) out.assets = visibleFiles(out.assets, view);
    return out as E;
}

interface Computed {
    currentSpouse: { id: string; status: string } | null;
    siblings: string[];
    children: string[];
    allSpouses: Array<{ id: string; status: string; sortDate: string | null }>;
}

/** A `GET /api/people/:id` body as a guest sees it (the person itself is public). */
export function redactPersonBody<B extends Record<string, unknown>>(body: B, view: PrivacyView): B {
    const out: Record<string, unknown> = { ...body };
    delete out._gedcom;
    const relationships = out.relationships as { parents?: Array<{ id: string; type: string }> } | undefined;
    if (relationships?.parents) {
        out.relationships = { ...relationships, parents: relationships.parents.map(p => ({ ...p, id: redactId(p.id, view) })) };
    }
    if (Array.isArray(out.events)) out.events = (out.events as EventLike[]).map(e => redactEvent(e, view));
    if (Array.isArray(out.assets)) out.assets = visibleFiles(out.assets as string[], view);
    if (typeof out.scrapbook_md === 'string') out.scrapbook_md = redactMentions(out.scrapbook_md, view);
    const computed = out._computed as Computed | undefined;
    if (computed) {
        out._computed = {
            currentSpouse: computed.currentSpouse ? { ...computed.currentSpouse, id: redactId(computed.currentSpouse.id, view) } : null,
            siblings: computed.siblings.map(id => redactId(id, view)),
            children: computed.children.map(id => redactId(id, view)),
            allSpouses: computed.allSpouses.map(s => ({ ...s, id: redactId(s.id, view) })),
        };
    }
    out.timeline = redactTimeline(out.timeline, view);
    return out as B;
}

type TimelineEntry = { type: string; id?: string; data?: EventLike };

/** Story node ids (`<id>.md`) of private stories, for `sliceTimeline`. */
export function hiddenStoryNodes(view: PrivacyView): Set<string> {
    return new Set([...view.stories].map(id => `${id}.md`));
}

/** Timeline events as a guest sees them (private stories are left out by `sliceTimeline`). */
function redactTimelineItems(items: TimelineEntry[], view: PrivacyView): TimelineEntry[] {
    return items.map(item => (item.type !== 'story' && item.data ? { ...item, data: redactEvent(item.data, view) } : item));
}

function redactTimeline(timeline: unknown, view: PrivacyView): unknown {
    if (Array.isArray(timeline)) return redactTimelineItems(timeline as TimelineEntry[], view);
    if (timeline && typeof timeline === 'object' && Array.isArray((timeline as { items?: unknown }).items)) {
        const paged = timeline as { items: TimelineEntry[] };
        return { ...paged, items: redactTimelineItems(paged.items, view) };
    }
    return timeline;
}
