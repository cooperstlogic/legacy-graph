// Commit message details for person edits (SPECIFICATION.md §7.1 Commit Message).
import { describe, it, expect } from 'vitest';
import { changedPersonFields } from '../../src/api/versioning';
import { PersonSchema, toSlimPerson } from '../../src/schemas/PersonSchema';

const base = PersonSchema.parse({
    version: '5.1', id: 'N_a-b-1900-x-12345678', created: '2024-01-01T00:00:00.000Z', last_modified: '2024-01-01T00:00:00.000Z',
    names: [{ first: 'A', last: 'B', primary: true }], sex: 'U', relationships: { parents: [] },
});

describe('changedPersonFields', () => {
    it('names the private flag when it changes', () => {
        expect(changedPersonFields(toSlimPerson(base), { ...base, private: true })).toEqual(['private']);
        expect(changedPersonFields(toSlimPerson({ ...base, private: true }), { ...base, private: false })).toEqual(['private']);
    });

    it('treats an absent private flag as false', () => {
        expect(changedPersonFields(toSlimPerson(base), { ...base, private: false })).toEqual([]);
    });
});
