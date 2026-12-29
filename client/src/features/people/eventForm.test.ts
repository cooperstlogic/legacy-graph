import { describe, it, expect } from 'vitest';
import { eventForm, takeSaved } from './eventForm';

const event = { id: 'e', type: 'marriage', partner_id: 'b', status: 'married', description: 'Her note', assets: ['a.jpg'] };
const saved = {
    ...event, description: 'Her note\n\nHis note', site_name: 'Chapel', location: { name: 'Oslo' },
    date: '1900', sort_date: '1900-01-01', assets: ['a.jpg', 'new.jpg', 'his.jpg'],
};

describe('takeSaved', () => {
    it('takes what the server added into fields the user left alone', () => {
        expect(takeSaved(eventForm(event), event, saved)).toEqual(eventForm(saved));
    });

    it('keeps what the user changed', () => {
        const form = { ...eventForm(event), siteName: 'Town hall', status: 'divorced', locationQuery: 'Bergen', endDate: '1901', isRange: true };
        expect(takeSaved(form, event, saved)).toMatchObject({
            siteName: 'Town hall', status: 'divorced', locationQuery: 'Bergen', locationPlace: null,
            // The dates go together
            date: '', endDate: '1901', isRange: true,
        });
    });

    it('adds the partner\'s text below a description being edited, once', () => {
        const form = { ...eventForm(event), description: 'Her longer note' };
        const taken = takeSaved(form, event, saved);
        expect(taken.description).toBe('Her longer note\n\nHis note');
        expect(takeSaved(taken, event, saved).description).toBe('Her longer note\n\nHis note');
        expect(takeSaved({ ...form, description: '' }, event, saved).description).toBe('His note');
        const without = { ...event, description: undefined };
        expect(takeSaved({ ...form, description: 'Typed' }, without, { ...event, description: 'His note' }).description).toBe('Typed\n\nHis note');
        // Text that was rewritten elsewhere is no addition
        expect(takeSaved(form, event, { ...event, description: 'Her notes' }).description).toBe('Her longer note');
    });

    it('keeps photos linked or taken off in the form', () => {
        const form = { ...eventForm(event), assets: ['linked.jpg'] };
        expect(takeSaved(form, event, saved).assets).toEqual(['linked.jpg', 'new.jpg', 'his.jpg']);
        expect(takeSaved(eventForm(event), event, { ...event, assets: [] }).assets).toEqual([]);
    });
});
