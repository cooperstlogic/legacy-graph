// src/core/personLinks.ts — links to other people that cannot be true (SPECIFICATION.md §4.1)
import type { SlimPerson } from '../schemas/PersonSchema';

/**
 * The person without a parent that is themself, and with each parent once (the first entry
 * stays). Applied wherever a person file is read, so the next save cleans the file.
 */
export function dropImpossibleParents<P extends Pick<SlimPerson, 'id' | 'relationships'>>(person: P): P {
    const seen = new Set<string>([person.id]);
    const parents = person.relationships.parents.filter(({ id }) => {
        if (seen.has(id)) return false;
        seen.add(id);
        return true;
    });
    if (parents.length === person.relationships.parents.length) return person;
    console.warn(`[PersonLinks] ${person.id}: ignored a parent that is the person themself or listed twice`);
    return { ...person, relationships: { ...person.relationships, parents } };
}
