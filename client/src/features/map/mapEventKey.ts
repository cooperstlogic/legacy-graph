import type { MapEvent } from './types';

type Keyed = Pick<MapEvent, 'id' | 'person_id'>;

/** Tells an event on the map apart from all others: a marriage is on both partners with one id. */
export const mapEventKey = (event: Keyed): string => `${event.person_id}:${event.id}`;

/** The event of a `?event=` link. Older links have only the event's id. */
export const findMapEvent = <E extends Keyed>(events: E[], key: string): E | undefined =>
    events.find(e => mapEventKey(e) === key) ?? events.find(e => e.id === key);
