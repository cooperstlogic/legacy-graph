/** An entry of `_computed.allSpouses`. */
export interface SpouseSummary {
    id: string;
    /** `married`, `divorced` or `widowed`. */
    status: string;
    /** Date of the latest dated marriage. */
    sortDate: string | null;
}

/** How a marriage stands, e.g. "Married 1900" or "Divorced · married 1900". */
export function marriageLabel({ status, sortDate }: Pick<SpouseSummary, 'status' | 'sortDate'>): string {
    const year = sortDate?.slice(0, 4);
    if (status === 'married') return year ? `Married ${year}` : 'Married';
    const label = status.charAt(0).toUpperCase() + status.slice(1);
    return year ? `${label} · married ${year}` : label;
}

type Event = Record<string, unknown>;

/** Whether an event is a marriage or divorce with this person. */
export const isMarriageWith = (event: Event, partnerId: string): boolean =>
    (event.type === 'marriage' || event.type === 'divorce') && event.partner_id === partnerId;
