import { describe, it, expect } from 'vitest';
import { isMarriageWith, marriageLabel } from './marriage';

describe('marriageLabel', () => {
    it('says how the marriage stands, with its year when known', () => {
        expect(marriageLabel({ status: 'married', sortDate: '1900-05-01' })).toBe('Married 1900');
        expect(marriageLabel({ status: 'married', sortDate: null })).toBe('Married');
        expect(marriageLabel({ status: 'divorced', sortDate: '1900-05-01' })).toBe('Divorced · married 1900');
        expect(marriageLabel({ status: 'widowed', sortDate: null })).toBe('Widowed');
    });
});

describe('isMarriageWith', () => {
    it('takes marriages and divorces with that person only', () => {
        expect(isMarriageWith({ type: 'divorce', partner_id: 'N_a' }, 'N_a')).toBe(true);
        expect(isMarriageWith({ type: 'marriage', partner_id: 'N_b' }, 'N_a')).toBe(false);
        expect(isMarriageWith({ type: 'engagement', partner_id: 'N_a' }, 'N_a')).toBe(false);
    });
});
