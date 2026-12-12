import { describe, it, expect } from 'vitest';
import { comparePersonSummaries, findPersonFile, summarizePersonYaml } from './personSnapshot';

const yamlFor = (first: string, extra = '') => `schema_version: "5.1"
id: N_ada-1
names:
  - first: ${first}
    last: Lovelace
    primary: true
  - first: Augusta
    last: Byron
sex: F
events:
  - id: e1
    type: birth
    date: "1815"
  - id: e2
    type: death
    date: "1852"
assets: [a.jpg, b.jpg]
relationships:
  parents: [N_byron-1]
${extra}`;

describe('summarizePersonYaml', () => {
    it('reads the primary name, counts and life years', () => {
        expect(summarizePersonYaml(yamlFor('Ada'))).toEqual({
            name: 'Ada Lovelace',
            sex: 'F',
            birth: '1815',
            death: '1852',
            events: 2,
            assets: 2,
            parents: 1,
        });
    });

    it('copes with missing optional parts', () => {
        expect(summarizePersonYaml('id: N_x\nnames:\n  - first: Solo\n')).toEqual({
            name: 'Solo', sex: null, birth: null, death: null, events: 0, assets: 0, parents: 0,
        });
    });

    it('is null for YAML that is not a person', () => {
        expect(summarizePersonYaml('just a string')).toBeNull();
        expect(summarizePersonYaml(': : not yaml [')).toBeNull();
    });
});

describe('comparePersonSummaries', () => {
    it('lists every field with whether it changes', () => {
        const current = summarizePersonYaml(yamlFor('Augusta Ada'))!;
        const target = summarizePersonYaml(yamlFor('Ada'))!;
        const rows = comparePersonSummaries(current, target);
        expect(rows.find(r => r.label === 'Name')).toEqual({ label: 'Name', current: 'Augusta Ada Lovelace', target: 'Ada Lovelace', changed: true });
        expect(rows.find(r => r.label === 'Events')).toEqual({ label: 'Events', current: '2', target: '2', changed: false });
        expect(rows.map(r => r.label)).toEqual(['Name', 'Sex', 'Born', 'Died', 'Events', 'Assets', 'Parents']);
    });

    it('shows a deleted person as absent now', () => {
        const target = summarizePersonYaml(yamlFor('Ada'))!;
        const rows = comparePersonSummaries(null, target);
        expect(rows.every(r => r.current === '—' && r.changed)).toBe(true);
    });
});

describe('findPersonFile', () => {
    const files = [
        { path: 'people/N_other.yaml', after: 'x' },
        { path: 'people/N_ada-1.yaml', after: 'y' },
        { path: 'stories/N_ada-1.yaml.md', after: 'z' },
    ];

    it('finds the person file by id', () => {
        expect(findPersonFile(files, 'N_ada-1')?.after).toBe('y');
    });

    it('is undefined when the commit did not list it', () => {
        expect(findPersonFile(files, 'N_missing')).toBeUndefined();
    });
});
