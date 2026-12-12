// A person at a point in history, summarized for the restore preview (SPECIFICATION.md §6.12
// RestoreDialog): a field-level comparison aimed at non-technical users, not a line diff.
import { load } from 'js-yaml';

export interface PersonSummary {
    name: string;
    sex: string | null;
    birth: string | null;
    death: string | null;
    events: number;
    assets: number;
    parents: number;
}

type Loose = Record<string, unknown>;
const isObject = (v: unknown): v is Loose => typeof v === 'object' && v !== null && !Array.isArray(v);
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const text = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : typeof v === 'number' ? String(v) : null);

function eventDate(events: unknown[], type: string): string | null {
    const event = events.find(e => isObject(e) && e.type === type);
    return isObject(event) ? text(event.date) : null;
}

/** Summarize a person object (as stored in YAML or returned by the API); null if it is not one. */
export function summarizePerson(person: unknown): PersonSummary | null {
    // A person always has an id; anything else (other YAML, a parse oddity) is not one
    if (!isObject(person) || typeof person.id !== 'string') return null;
    const names = list(person.names).filter(isObject);
    const primary = names.find(n => n.primary === true) ?? names[0];
    const name = primary ? [text(primary.first), text(primary.last)].filter(Boolean).join(' ') : '';
    const events = list(person.events);
    const relationships = isObject(person.relationships) ? person.relationships : {};
    return {
        name: name || 'Unnamed',
        sex: text(person.sex),
        birth: eventDate(events, 'birth'),
        death: eventDate(events, 'death'),
        events: events.length,
        assets: list(person.assets).length,
        parents: list(relationships.parents).length,
    };
}

/** Summarize a person YAML file; null if it does not parse as a person. */
export function summarizePersonYaml(yamlText: string): PersonSummary | null {
    try {
        return summarizePerson(load(yamlText));
    } catch {
        return null;
    }
}

export interface ComparisonRow {
    label: string;
    current: string;
    target: string;
    changed: boolean;
}

const FIELDS: Array<[string, (s: PersonSummary) => string]> = [
    ['Name', s => s.name],
    ['Sex', s => s.sex ?? '—'],
    ['Born', s => s.birth ?? '—'],
    ['Died', s => s.death ?? '—'],
    ['Events', s => String(s.events)],
    ['Assets', s => String(s.assets)],
    ['Parents', s => String(s.parents)],
];

/** One row per field: now vs. after the restore. `current` null = the person is deleted now. */
export function comparePersonSummaries(current: PersonSummary | null, target: PersonSummary): ComparisonRow[] {
    return FIELDS.map(([label, read]) => {
        const now = current ? read(current) : '—';
        const then = read(target);
        return { label, current: now, target: then, changed: !current || now !== then };
    });
}

/** The person's YAML file among a commit's changed files. */
export function findPersonFile<T extends { path: string }>(files: T[], personId: string): T | undefined {
    return files.find(f => f.path.startsWith('people/') && f.path.endsWith(`/${personId}.yaml`));
}
