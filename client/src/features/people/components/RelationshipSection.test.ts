import { describe, it, expect } from 'vitest';
import { relationshipKeys } from './RelationshipSection';

describe('relationshipKeys', () => {
    it('gives every entry its own key, even two private placeholders', () => {
        const keys = relationshipKeys(['N_a', 'N_private', 'N_private']);
        expect(new Set(keys).size).toBe(3);
    });
});
