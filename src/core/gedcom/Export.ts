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

/** Longest value put on one line before the rest moves to `CONC` lines (GEDCOM lines ≤ 255). */
const MAX_VALUE_LENGTH = 200;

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

/**
 * Push `<level> <tag> <value>`, continuing line breaks on `CONT` lines and long lines on
 * `CONC` lines one level down, so no line exceeds GEDCOM's length limit.
 */
export function pushValue(lines: string[], level: number, tag: string, value: string): void {
    const sub = level + 1;
    value.split(/\r\n|\r|\n/).forEach((text, index) => {
        const chunks: string[] = [];
        let start = 0;
        do {
            let end = Math.min(start + MAX_VALUE_LENGTH, text.length);
            // Never split next to a space: readers may trim line values
            while (end < text.length && end > start + 1 && (text[end - 1] === ' ' || text[end] === ' ')) end--;
            chunks.push(text.slice(start, end));
            start = end;
        } while (start < text.length);
        chunks.forEach((chunk, c) => {
            const head = index === 0 && c === 0 ? `${level} ${tag}` : c === 0 ? `${sub} CONT` : `${sub} CONC`;
            lines.push(chunk ? `${head} ${chunk}` : head);
        });
    });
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
            '1 DATE ' + new Date().toISOString().split('T')[0],
        ];

        for (const person of people) this.exportIndividual(person, lines);
        for (const family of this.buildFamilyRecords(people)) this.exportFamily(family, lines);

        lines.push('0 TRLR');
        return lines.join('\n');
    }

    private pushPlace(lines: string[], event: Event): void {
        if (event.date) lines.push(`2 DATE ${event.date}`);
        if (event.location?.name) lines.push(`2 PLAC ${event.location.name}`);
        if (event.site_name) lines.push(`2 ADDR ${event.site_name}`);
    }

    private exportIndividual(person: Person, lines: string[]): void {
        lines.push(`0 @${person.id}@ INDI`);

        const primaryName = person.names.find(n => n.primary) || person.names[0];
        if (primaryName) {
            lines.push(`1 NAME ${primaryName.first} /${primaryName.last}/`);
            if (primaryName.nickname) lines.push(`2 NICK ${primaryName.nickname}`);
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
                lines.push(value ? `1 ${tag} ${value}` : `1 ${tag}`);
                this.pushPlace(lines, event);
                if (event.type === 'death' && 'cause' in event && event.cause) lines.push(`2 CAUS ${event.cause}`);
                if (event.type === 'occupation' && 'organization' in event && event.organization) {
                    lines.push(`2 NOTE Organization: ${event.organization}`);
                }
                if (event.type === 'education' && 'degree' in event && event.degree) {
                    lines.push(`2 NOTE Degree: ${event.degree}`);
                }
            } else if (EVEN_TYPES[event.type]) {
                lines.push('1 EVEN');
                lines.push(`2 TYPE ${EVEN_TYPES[event.type]}`);
                this.pushPlace(lines, event);
                if (event.type === 'military_service') {
                    if ('branch' in event && event.branch) lines.push(`2 NOTE Branch: ${event.branch}`);
                    if ('rank' in event && event.rank) lines.push(`2 NOTE Rank: ${event.rank}`);
                }
            } else if (event.type === 'generic') {
                lines.push('1 EVEN');
                if ('title' in event && event.title) lines.push(`2 TYPE ${event.title}`);
                this.pushPlace(lines, event);
            }
        }

        if (person.scrapbook_md && person.scrapbook_md.trim()) {
            pushValue(lines, 1, 'NOTE', person.scrapbook_md.trim());
        }

        // Re-emit preserved _gedcom tags (RESN is already written for a private person)
        if (person._gedcom) {
            for (const [tag, value] of Object.entries(person._gedcom)) {
                if (value === undefined || value === null) continue;
                if (tag === 'RESN' && person.private === true) continue;
                pushValue(lines, 1, tag, String(value));
            }
        }
    }

    /**
     * One family per pair of parents and per couple with marriage/divorce events, merged
     * when they are the same pair. Linear: people and families are looked up by id/key.
     */
    private buildFamilyRecords(people: Person[]): FamilyRecord[] {
        const sexById = new Map(people.map(p => [p.id, p.sex]));
        const families: FamilyRecord[] = [];
        const familyByKey = new Map<string, FamilyRecord>();

        /** HUSB/WIFE for a pair: male → HUSB, female → WIFE, anyone else the free slot. */
        const slots = (ids: string[]): { husband?: string; wife?: string } => {
            const sorted = [...ids].sort();
            let husband = sorted.find(id => sexById.get(id) === 'M');
            let wife = sorted.find(id => sexById.get(id) === 'F');
            for (const id of sorted) {
                if (id === husband || id === wife) continue;
                if (!husband) husband = id;
                else if (!wife) wife = id;
            }
            return { husband, wife };
        };

        const familyFor = (ids: string[]): FamilyRecord => {
            const key = [...new Set(ids)].sort().join('\u0000');
            let family = familyByKey.get(key);
            if (!family) {
                family = { id: `F${families.length + 1}`, ...slots([...new Set(ids)]), children: [] };
                familyByKey.set(key, family);
                families.push(family);
            }
            return family;
        };

        for (const person of people) {
            // Up to two parents per family record (GEDCOM has HUSB and WIFE only)
            const parentIds = [...new Set(person.relationships.parents.map(p => p.id))].slice(0, 2);
            if (parentIds.length === 0) continue;
            const family = familyFor(parentIds);
            if (!family.children.includes(person.id)) family.children.push(person.id);
        }

        for (const person of people) {
            for (const event of person.events) {
                if (event.type !== 'marriage' && event.type !== 'divorce') continue;
                if (!('partner_id' in event) || !event.partner_id || event.partner_id === person.id) continue;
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

        return families;
    }

    private exportFamilyEvent(tag: string, event: FamilyEvent | undefined, lines: string[]): void {
        if (!event) return;
        lines.push(`1 ${tag}`);
        if (event.date) lines.push(`2 DATE ${event.date}`);
        if (event.location) lines.push(`2 PLAC ${event.location}`);
        if (event.site_name) lines.push(`2 ADDR ${event.site_name}`);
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
