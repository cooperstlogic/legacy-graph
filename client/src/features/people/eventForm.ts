import type { Place } from '@/shared/api/people';
import { formatPlaceDisplay } from '@/shared/lib/places';

type Event = Record<string, unknown>;

/** What the event editor's fields hold, apart from the event's type. */
export interface EventForm {
    date: string;
    endDate: string;
    isRange: boolean;
    locationQuery: string;
    locationPlace: Place | null;
    siteName: string;
    description: string;
    partnerId: string;
    status: string;
    cause: string;
    title: string;
    organization: string;
    institution: string;
    degree: string;
    householdId: string;
    branch: string;
    rank: string;
    assets: string[];
}

/** The fields as an event fills them, or empty for a new one. */
export function eventForm(event: Event | undefined): EventForm {
    const text = (field: string) => (event?.[field] as string | undefined) ?? '';
    const location = event?.location;
    const place = location && typeof location === 'object' && 'name' in location ? location as Place : null;
    return {
        date: text('date'),
        endDate: text('end_date'),
        isRange: Boolean(event?.end_date || event?.sort_end_date),
        locationQuery: place ? formatPlaceDisplay(place) : typeof location === 'string' ? location : '',
        locationPlace: place,
        siteName: text('site_name'),
        description: text('description'),
        partnerId: text('partner_id'),
        status: text('status') || 'married',
        cause: text('cause'),
        title: text('title'),
        organization: text('organization'),
        institution: text('institution'),
        degree: text('degree'),
        householdId: text('household_id'),
        branch: text('branch'),
        rank: text('rank'),
        assets: (event?.assets as string[] | undefined) ?? [],
    };
}

/** Fields that say one thing together: changing one of them keeps all of them. */
const GROUPS: Array<Array<keyof EventForm>> = [
    ['date', 'endDate', 'isRange'], ['locationQuery', 'locationPlace'], ['siteName'], ['partnerId'], ['status'],
    ['cause'], ['title'], ['organization'], ['institution'], ['degree'], ['householdId'], ['branch'], ['rank'],
];

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** A description being edited, with the text that a save added below the one it started from. */
function withAddedText(text: string, from: string, saved: string): string {
    if (text === from) return saved;
    if (!saved.startsWith(from)) return text;
    const added = saved.slice(from.length).replace(/^\n\n/, '');
    if (!added || text.includes(added) || (from && !saved.startsWith(`${from}\n\n`))) return text;
    return text ? `${text}\n\n${added}` : added;
}

/**
 * The form after a write made while it stays open (an upload, a photo taken off). The answer
 * may hold what only the partner's copy of a marriage had (SPECIFICATION.md §5.5): the next
 * save would take a form without it to mean that the user removed it. `from` is the event the
 * form was filled from or last sent, `saved` the one the server answered with. What the user
 * changed since `from` stays.
 */
export function takeSaved(form: EventForm, from: Event, saved: Event): EventForm {
    const [was, is] = [eventForm(from), eventForm(saved)];
    const next = { ...form };
    for (const group of GROUPS) {
        if (group.every(field => same(form[field], was[field]))) {
            Object.assign(next, Object.fromEntries(group.map(field => [field, is[field]])));
        }
    }
    next.description = withAddedText(form.description, was.description, is.description);
    next.assets = [
        ...form.assets.filter(f => is.assets.includes(f) || !was.assets.includes(f)),
        ...is.assets.filter(f => !was.assets.includes(f) && !form.assets.includes(f)),
    ];
    return next;
}
