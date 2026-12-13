// GEDCOM 5.5.1 export (SPECIFICATION.md §4.3; what is and is not exported: §5.3 GET /api/export/gedcom)
import { Person } from '../../schemas/PersonSchema';

type Event = Person['events'][number];

export interface FamilyEvent {
    date: string;
    location: string;
    site_name?: string;
}

export interface FamilyRecord {
    id: string;
    husband?: string;
    wife?: string;
    children: string[];
    marriage?: FamilyEvent;
    divorce?: FamilyEvent;
}

/** Longest value on one line; the rest moves to `CONC` lines or, for one-line fields, is cut.
 *  With the level, a tag of up to 31 characters and the delimiters, a line stays ≤ 255. */
const MAX_VALUE_LENGTH = 200;

/** Longest first or last name, so `NAME first /last/` fits on one line. */
const MAX_NAME_PART = 90;

/** The one submitter record the header points to (5.5.1 requires `HEAD.SUBM`). */
const SUBMITTER_ID = 'SUBM1';

/** A `_gedcom` key that can be written back as a tag (GEDCOM tags are ≤ 31 characters). */
const GEDCOM_TAG = /^[A-Za-z0-9_]{1,31}$/;

const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];

/** Events written as `1 <TAG>` on the individual. */
const EVENT_TAGS: Record<string, string> = {
    birth: 'BIRT',
    death: 'DEAT',
    baptism: 'CHR',
    burial: 'BURI',
    census: 'CENS',
    residence: 'RESI',
    occupation: 'OCCU',
    education: 'EDUC',
    emigration: 'EMIG',
    immigration: 'IMMI',
    adoption: 'ADOP',
};

/** Events written as `1 EVEN` + `2 TYPE <title>`. */
const EVEN_TYPES: Record<string, string> = {
    engagement: 'Engagement',
    military_service: 'Military Service',
};

/** GEDCOM writes a literal `@` in a value as `@@`. */
function escapeAt(text: string): string {
    return text.replace(/@/g, '@@');
}

const isHighSurrogate = (code: number) => code >= 0xd800 && code <= 0xdbff;

/** Whether cutting `text` at `end` would split an escaped `@@` (an odd run of `@` before it). */
function splitsEscape(text: string, end: number): boolean {
    let run = 0;
    for (let i = end - 1; i >= 0 && text[i] === '@'; i--) run++;
    return run % 2 === 1;
}

/**
 * Where to end a piece of `text` that starts at `start` and holds at most `max` characters:
 * never inside a surrogate pair (an emoji) or an escaped `@@`, and preferably not next to a
 * space (other readers trim line values).
 */
function cutAt(text: string, start: number, max: number): number {
    if (text.length - start <= max) return text.length;
    const unsafe = (end: number) => isHighSurrogate(text.charCodeAt(end - 1)) || splitsEscape(text, end);
    for (let end = start + max; end > start + 1; end--) {
        if (!unsafe(end) && text[end - 1] !== ' ' && text[end] !== ' ') return end;
    }
    for (let end = start + max; end > start + 1; end--) {
        if (!unsafe(end)) return end;
    }
    return start + max;
}

/** A value for a one-line field: line breaks become spaces, `@` is escaped, and it is cut to `max`. */
function oneLine(value: string, max = MAX_VALUE_LENGTH): string {
    const text = escapeAt(value.replace(/\r\n|\r|\n/g, ' '));
    return text.slice(0, cutAt(text, 0, max));
}

/**
 * Push `<level> <tag> <value>`, continuing line breaks on `CONT` lines and long lines on
 * `CONC` lines one level down, so no line exceeds GEDCOM's length limit. `@` is escaped.
 */
export function pushValue(lines: string[], level: number, tag: string, value: string): void {
    const sub = level + 1;
    value.split(/\r\n|\r|\n/).forEach((line, index) => {
        const text = escapeAt(line);
        let start = 0;
        let first = true;
        do {
            const end = cutAt(text, start, MAX_VALUE_LENGTH);
            const chunk = text.slice(start, end);
            const head = index === 0 && first ? `${level} ${tag}` : first ? `${sub} CONT` : `${sub} CONC`;
            lines.push(chunk ? `${head} ${chunk}` : head);
            start = end;
            first = false;
        } while (start < text.length);
    });
}

/** Today (UTC) as a GEDCOM date: `13 DEC 2026`. */
function gedcomDate(date: Date): string {
    return `${date.getUTCDate()} ${MONTHS[date.getUTCMonth()]} ${date.getUTCFullYear()}`;
}

interface FamilyLinks {
    families: FamilyRecord[];
    /** Families a person is a child in (`FAMC`). */
    childIn: Map<string, string[]>;
    /** Families a person is a partner in (`FAMS`). */
    partnerIn: Map<string, string[]>;
}

export class GedcomExporter {

    /**
     * Exports an array of Person objects to a valid GEDCOM 5.5.1 string.
     */
    public exportPeople(people: Person[]): string {
        const lines: string[] = [
            '0 HEAD',
            '1 SOUR LegacyGraph',
            '2 VERS 1.0.0',
            '2 NAME LegacyGraph',
            '1 GEDC',
            '2 VERS 5.5.1',
            '2 FORM LINEAGE-LINKED',
            '1 CHAR UTF-8',
            '1 DATE ' + gedcomDate(new Date()),
            `1 SUBM @${SUBMITTER_ID}@`,
            `0 @${SUBMITTER_ID}@ SUBM`,
            '1 NAME LegacyGraph',
        ];

        const links = this.buildFamilyRecords(people);
        for (const person of people) this.exportIndividual(person, links, lines);
        for (const family of links.families) this.exportFamily(family, lines);

        lines.push('0 TRLR');
        return lines.join('\n');
    }

    private pushPlace(lines: string[], event: Event): void {
        if (event.date) lines.push(`2 DATE ${oneLine(event.date)}`);
        if (event.location?.name) lines.push(`2 PLAC ${oneLine(event.location.name)}`);
        if (event.site_name) lines.push(`2 ADDR ${oneLine(event.site_name)}`);
    }

    private exportIndividual(person: Person, links: FamilyLinks, lines: string[]): void {
        lines.push(`0 @${person.id}@ INDI`);

        const primaryName = person.names.find(n => n.primary) || person.names[0];
        if (primaryName) {
            // A slash would end the surname early: NAME has no escape for it
            const part = (s: string) => oneLine(s.replace(/\//g, ' '), MAX_NAME_PART);
            lines.push(`1 NAME ${part(primaryName.first)} /${part(primaryName.last)}/`);
            if (primaryName.nickname) lines.push(`2 NICK ${oneLine(primaryName.nickname)}`);
        }

        lines.push(`1 SEX ${person.sex}`);
        if (person.private === true) lines.push('1 RESN privacy');

        for (const event of person.events) {
            // Marriages and divorces are written on the family (FAM) records
            if (event.type === 'marriage' || event.type === 'divorce') continue;

            const tag = EVENT_TAGS[event.type];
            if (tag) {
                // OCCU's value is the occupation and EDUC's the education: import reads them
                // back as the title and the institution
                const value = event.type === 'occupation' && 'title' in event ? event.title
                    : event.type === 'education' && 'institution' in event ? event.institution : '';
                lines.push(value ? `1 ${tag} ${oneLine(value)}` : `1 ${tag}`);
                this.pushPlace(lines, event);
                if (event.type === 'death' && 'cause' in event && event.cause) lines.push(`2 CAUS ${oneLine(event.cause)}`);
                if (event.type === 'occupation' && 'organization' in event && event.organization) {
                    pushValue(lines, 2, 'NOTE', `Organization: ${event.organization}`);
                }
                if (event.type === 'education' && 'degree' in event && event.degree) {
                    pushValue(lines, 2, 'NOTE', `Degree: ${event.degree}`);
                }
            } else if (EVEN_TYPES[event.type]) {
                lines.push('1 EVEN');
                lines.push(`2 TYPE ${EVEN_TYPES[event.type]}`);
                this.pushPlace(lines, event);
                if (event.type === 'military_service') {
                    if ('branch' in event && event.branch) pushValue(lines, 2, 'NOTE', `Branch: ${event.branch}`);
                    if ('rank' in event && event.rank) pushValue(lines, 2, 'NOTE', `Rank: ${event.rank}`);
                }
            } else if (event.type === 'generic') {
                lines.push('1 EVEN');
                if ('title' in event && event.title) lines.push(`2 TYPE ${oneLine(event.title)}`);
                this.pushPlace(lines, event);
            }
        }

        // As written: indentation and line breaks matter in Markdown
        if (person.scrapbook_md && person.scrapbook_md.trim()) {
            pushValue(lines, 1, 'NOTE', person.scrapbook_md);
        }

        // Re-emit preserved _gedcom tags: text, number or yes/no values under a valid tag
        // (other entries, e.g. batch geocoding's `original_locations` object, are app data).
        // RESN is already written for a private person.
        if (person._gedcom) {
            for (const [tag, value] of Object.entries(person._gedcom)) {
                if (!GEDCOM_TAG.test(tag)) continue;
                if (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'boolean') continue;
                if (tag === 'RESN' && person.private === true) continue;
                pushValue(lines, 1, tag, String(value));
            }
        }

        for (const id of links.childIn.get(person.id) ?? []) lines.push(`1 FAMC @${id}@`);
        for (const id of links.partnerIn.get(person.id) ?? []) lines.push(`1 FAMS @${id}@`);
    }

    /**
     * Families for parents and children and for couples with marriage/divorce events, merged
     * when they are the same pair, with each person's FAMC/FAMS links. Only people being
     * exported are referenced. A child's parents go two to a family, in the order listed, so
     * a third parent is in a family of their own. Linear: lookups by id/key.
     */
    private buildFamilyRecords(people: Person[]): FamilyLinks {
        const sexById = new Map(people.map(p => [p.id, p.sex]));
        const families: FamilyRecord[] = [];
        const familyByKey = new Map<string, FamilyRecord>();

        /** HUSB/WIFE: a man and anyone else, man HUSB; a woman and anyone else, woman WIFE;
         *  otherwise (same sex, or neither male nor female) the first by id is HUSB. */
        const slots = (ids: string[]): { husband?: string; wife?: string } => {
            const [a, b] = [...ids].sort();
            if (b === undefined) return sexById.get(a) === 'F' ? { wife: a } : { husband: a };
            const [sa, sb] = [sexById.get(a), sexById.get(b)];
            if (sa === 'M' && sb !== 'M') return { husband: a, wife: b };
            if (sb === 'M' && sa !== 'M') return { husband: b, wife: a };
            if (sa === 'F' && sb !== 'F') return { husband: b, wife: a };
            if (sb === 'F' && sa !== 'F') return { husband: a, wife: b };
            return { husband: a, wife: b };
        };

        const familyFor = (ids: string[]): FamilyRecord => {
            const key = [...ids].sort().join('\u0000');
            let family = familyByKey.get(key);
            if (!family) {
                family = { id: `F${families.length + 1}`, ...slots(ids), children: [] };
                familyByKey.set(key, family);
                families.push(family);
            }
            return family;
        };

        for (const person of people) {
            const parentIds = [...new Set(person.relationships.parents.map(p => p.id))]
                .filter(id => sexById.has(id) && id !== person.id);
            for (let i = 0; i < parentIds.length; i += 2) {
                const family = familyFor(parentIds.slice(i, i + 2));
                if (!family.children.includes(person.id)) family.children.push(person.id);
            }
        }

        for (const person of people) {
            for (const event of person.events) {
                if (event.type !== 'marriage' && event.type !== 'divorce') continue;
                if (!('partner_id' in event) || !event.partner_id || event.partner_id === person.id) continue;
                if (!sexById.has(event.partner_id)) continue;
                const family = familyFor([person.id, event.partner_id]);
                const field = event.type === 'marriage' ? 'marriage' : 'divorce';
                // Both partners usually hold the event: the first one written wins
                if (!family[field]) {
                    family[field] = {
                        date: event.date || '',
                        location: event.location?.name || '',
                        site_name: event.site_name || '',
                    };
                }
            }
        }

        const childIn = new Map<string, string[]>();
        const partnerIn = new Map<string, string[]>();
        const add = (map: Map<string, string[]>, personId: string, familyId: string) => {
            const list = map.get(personId);
            if (list) list.push(familyId); else map.set(personId, [familyId]);
        };
        for (const family of families) {
            if (family.husband) add(partnerIn, family.husband, family.id);
            if (family.wife) add(partnerIn, family.wife, family.id);
            for (const child of family.children) add(childIn, child, family.id);
        }

        return { families, childIn, partnerIn };
    }

    private exportFamilyEvent(tag: string, event: FamilyEvent | undefined, lines: string[]): void {
        if (!event) return;
        lines.push(`1 ${tag}`);
        if (event.date) lines.push(`2 DATE ${oneLine(event.date)}`);
        if (event.location) lines.push(`2 PLAC ${oneLine(event.location)}`);
        if (event.site_name) lines.push(`2 ADDR ${oneLine(event.site_name)}`);
    }

    private exportFamily(family: FamilyRecord, lines: string[]): void {
        lines.push(`0 @${family.id}@ FAM`);
        if (family.husband) lines.push(`1 HUSB @${family.husband}@`);
        if (family.wife) lines.push(`1 WIFE @${family.wife}@`);
        this.exportFamilyEvent('MARR', family.marriage, lines);
        this.exportFamilyEvent('DIV', family.divorce, lines);
        for (const childId of family.children) lines.push(`1 CHIL @${childId}@`);
    }
}
