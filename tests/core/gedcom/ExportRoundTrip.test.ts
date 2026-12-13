// Export → import round trips the GEDCOM export endpoint relies on (SPECIFICATION.md §4.3, §5.3).
import { describe, it, expect } from 'vitest';
import { GedcomExporter } from '../../../src/core/gedcom/Export';
import { GedcomReader } from '../../../src/core/gedcom/Import';
import { PersonSchema, type Person } from '../../../src/schemas/PersonSchema';

const NOW = '2024-01-01T00:00:00.000Z';

function person(id: string, first: string, extra: Partial<Person> = {}): Person {
    return {
        version: '5.1', id, created: NOW, last_modified: NOW,
        names: [{ first, last: 'Roundtrip', primary: true }], sex: 'U', tags: [],
        relationships: { parents: [] }, events: [], assets: [], scrapbook_md: '',
        ...extra,
    };
}

async function roundTrip(people: Person[]): Promise<Person[]> {
    const back = (await new GedcomReader().parse(new GedcomExporter().exportPeople(people))).people;
    // What import writes must load again (BootLoader validates every file)
    for (const p of back) PersonSchema.parse(p);
    return back;
}

const byFirst = (people: Person[], first: string) => {
    const found = people.find(p => p.names[0].first === first);
    if (!found) throw new Error(`${first} missing after round trip`);
    return found;
};

const firstNamesOf = (people: Person[], ids: string[]) =>
    ids.map(id => people.find(p => p.id === id)?.names[0].first).sort();

describe('GEDCOM export round trip', () => {
    it('keeps parents whose sex is unknown', async () => {
        const back = await roundTrip([
            person('N_a', 'Avery'),
            person('N_b', 'Blake'),
            person('N_c', 'Casey', { relationships: { parents: [{ id: 'N_a', type: 'biological' }, { id: 'N_b', type: 'biological' }] } }),
        ]);
        const casey = byFirst(back, 'Casey');
        expect(firstNamesOf(back, casey.relationships.parents.map(p => p.id))).toEqual(['Avery', 'Blake']);
    });

    it('keeps a marriage between partners of unknown or the same sex', async () => {
        const back = await roundTrip([
            person('N_a', 'Avery', { events: [{ id: 'm', type: 'marriage', date: '1950', sort_date: '1950-01-01', partner_id: 'N_b', status: 'married', assets: [] }] }),
            person('N_b', 'Blake', { sex: 'U' }),
            person('N_d', 'Drew', { sex: 'M', events: [{ id: 'm2', type: 'marriage', date: '1960', sort_date: '1960-01-01', partner_id: 'N_e', status: 'married', assets: [] }] }),
            person('N_e', 'Emery', { sex: 'M' }),
        ]);
        const avery = byFirst(back, 'Avery');
        const marriage = avery.events.find(e => e.type === 'marriage');
        expect(marriage && 'partner_id' in marriage ? marriage.partner_id : null).toBe(byFirst(back, 'Blake').id);
        const drew = byFirst(back, 'Drew');
        const drewMarriage = drew.events.find(e => e.type === 'marriage');
        expect(drewMarriage && 'partner_id' in drewMarriage ? drewMarriage.partner_id : null).toBe(byFirst(back, 'Emery').id);
    });

    it('keeps divorces', async () => {
        const back = await roundTrip([
            person('N_h', 'Harold', {
                sex: 'M',
                events: [
                    { id: 'm', type: 'marriage', date: '1 JAN 2000', sort_date: '2000-01-01', partner_id: 'N_w', status: 'divorced', assets: [] },
                    { id: 'd', type: 'divorce', date: '1 JAN 2010', sort_date: '2010-01-01', partner_id: 'N_w', assets: [] },
                ],
            }),
            person('N_w', 'Wanda', { sex: 'F' }),
        ]);
        const harold = byFirst(back, 'Harold');
        const divorce = harold.events.find(e => e.type === 'divorce');
        expect(divorce?.date).toBe('1 JAN 2010');
        expect(divorce && 'partner_id' in divorce ? divorce.partner_id : null).toBe(byFirst(back, 'Wanda').id);
    });

    it('writes one family for parents who are also a married couple', () => {
        const gedcom = new GedcomExporter().exportPeople([
            person('N_h', 'Harold', { sex: 'M', events: [{ id: 'm', type: 'marriage', date: '1950', sort_date: '1950-01-01', partner_id: 'N_w', status: 'married', assets: [] }] }),
            person('N_w', 'Wanda', { sex: 'F', events: [{ id: 'm2', type: 'marriage', date: '1950', sort_date: '1950-01-01', partner_id: 'N_h', status: 'married', assets: [] }] }),
            person('N_k', 'Kid', { relationships: { parents: [{ id: 'N_h', type: 'biological' }, { id: 'N_w', type: 'biological' }] } }),
        ]);
        expect(gedcom.match(/ FAM$/gm)).toHaveLength(1);
        expect(gedcom).toContain('0 @F1@ FAM');
    });

    it('keeps a multi-line scrapbook as one note', async () => {
        const long = 'x'.repeat(450);
        const scrapbook_md = `First line\nSecond line\n\n${long}`;
        const gedcom = new GedcomExporter().exportPeople([person('N_n', 'Noel', { scrapbook_md })]);
        for (const line of gedcom.split('\n')) expect(line.length).toBeLessThanOrEqual(255);
        expect(gedcom).toContain('2 CONT Second line');
        const back = await new GedcomReader().parse(gedcom);
        expect(byFirst(back.people, 'Noel').scrapbook_md).toBe(scrapbook_md);
    });

    it('marks private people RESN privacy and reads it back as private', async () => {
        const gedcom = new GedcomExporter().exportPeople([
            person('N_p', 'Pat', { private: true, _gedcom: { RESN: 'privacy' } }),
            person('N_q', 'Quinn'),
        ]);
        expect(gedcom.match(/^1 RESN privacy$/gm)).toHaveLength(1);
        const back = (await new GedcomReader().parse(gedcom)).people;
        expect(byFirst(back, 'Pat').private).toBe(true);
        expect(byFirst(back, 'Pat')._gedcom?.RESN).toBeUndefined();
        expect(byFirst(back, 'Quinn').private).toBeUndefined();
    });

    it('keeps other RESN values in _gedcom', async () => {
        const back = (await new GedcomReader().parse('0 HEAD\n0 @I1@ INDI\n1 NAME Lee /Locked/\n1 RESN locked\n0 TRLR')).people;
        expect(back[0]._gedcom?.RESN).toBe('locked');
        expect(back[0].private).toBeUndefined();
    });

    it('keeps occupation titles, census and education events', async () => {
        const back = await roundTrip([
            person('N_o', 'Olive', {
                events: [
                    { id: '1', type: 'occupation', title: 'Engineer', date: '1930', sort_date: '1930-01-01', assets: [] },
                    { id: '2', type: 'census', date: '1940', sort_date: '1940-01-01', location: { name: 'Leeds' }, assets: [] },
                    { id: '3', type: 'education', institution: 'Leeds Grammar', date: '1920', sort_date: '1920-01-01', assets: [] },
                ],
            }),
        ]);
        const olive = byFirst(back, 'Olive');
        const occupation = olive.events.find(e => e.type === 'occupation');
        expect(occupation && 'title' in occupation ? occupation.title : null).toBe('Engineer');
        expect(olive.events.find(e => e.type === 'census')?.location?.name).toBe('Leeds');
        const education = olive.events.find(e => e.type === 'education');
        expect(education?.date).toBe('1920');
        expect(education && 'institution' in education ? education.institution : null).toBe('Leeds Grammar');
        expect(olive._gedcom?.CENS).toBeUndefined();
        expect(olive._gedcom?.EDUC).toBeUndefined();
    });

    describe('review fixes', () => {
        const LINE = /^\d{1,2} (?:@[^@]+@ )?[A-Za-z0-9_]+(?: .*)?$/;
        const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

        const expectWellFormed = (gedcom: string) => {
            for (const line of gedcom.split('\n')) {
                expect(line).toMatch(LINE);
                expect(line.length).toBeLessThanOrEqual(255);
                expect(line).not.toMatch(LONE_SURROGATE);
            }
        };

        it('keeps line breaks in short fields from starting new records', async () => {
            const people = [person('N_f', 'Flo\n0 @X1@ INDI', {
                events: [
                    { id: 'd', type: 'death', date: '1900\n0 @X2@ INDI', sort_date: '1900-01-01', cause: 'fever\n0 @X3@ INDI', location: { name: 'Leeds\nYorkshire' }, site_name: 'Ward 3\r\nBed 2', assets: [] },
                    { id: 'o', type: 'occupation', title: 'Weaver\nand spinner', organization: 'Mill\nCo', date: '1880', sort_date: '1880-01-01', assets: [] },
                    { id: 'g', type: 'generic', title: 'Moved\nhouse', date: '1890', sort_date: '1890-01-01', assets: [] },
                ],
            })];
            const gedcom = new GedcomExporter().exportPeople(people);
            expectWellFormed(gedcom);
            expect(gedcom).not.toMatch(/^0 @X\d@/m);
            const back = await roundTrip(people);
            expect(back).toHaveLength(1);
            const death = back[0].events.find(e => e.type === 'death');
            expect(death?.location?.name).toBe('Leeds Yorkshire');
            expect(back[0].events).toHaveLength(3);
        });

        it('keeps every line within 255 characters', () => {
            const long = 'P'.repeat(400);
            const gedcom = new GedcomExporter().exportPeople([person('N_l', 'L'.repeat(300), {
                events: [{ id: 'b', type: 'birth', date: '1900', sort_date: '1900-01-01', location: { name: long }, assets: [] }],
                _gedcom: { _LONG: long },
            })]);
            expectWellFormed(gedcom);
        });

        it('never splits an emoji or an escaped @ across lines', async () => {
            const scrapbook_md = `${'x'.repeat(199)}😀${'y'.repeat(60)}\n${'z'.repeat(199)}@${'w'.repeat(60)}`;
            const gedcom = new GedcomExporter().exportPeople([person('N_e', 'Emo', { scrapbook_md })]);
            expectWellFormed(gedcom);
            const back = await roundTrip([person('N_e', 'Emo', { scrapbook_md })]);
            expect(back[0].scrapbook_md).toBe(scrapbook_md);
        });

        it('brings long and multi-line _gedcom values back whole', async () => {
            const long = 'v'.repeat(450);
            const back = await roundTrip([person('N_g', 'Gem', { _gedcom: { _LONG: long, _MULTI: 'one\ntwo\n\nfour' } })]);
            expect(back[0]._gedcom?._LONG).toBe(long);
            expect(back[0]._gedcom?._MULTI).toBe('one\ntwo\n\nfour');
        });

        it('leaves out _gedcom entries that are not GEDCOM tags with text values', () => {
            const gedcom = new GedcomExporter().exportPeople([person('N_g', 'Gem', {
                _gedcom: { original_locations: { e1: 'Leeds' }, _LIST: ['a', 'b'], _NUM: 3, 'BAD TAG': 'x', _OK: 'yes' },
            })]);
            expect(gedcom).not.toContain('original_locations');
            expect(gedcom).not.toContain('[object Object]');
            expect(gedcom).not.toContain('BAD TAG');
            expect(gedcom).not.toContain('_LIST');
            expect(gedcom).toContain('1 _NUM 3');
            expect(gedcom).toContain('1 _OK yes');
        });

        it('writes no pointer to a person who is not exported', async () => {
            const people = [
                person('N_a', 'Avery', { sex: 'M', events: [{ id: 'm', type: 'marriage', date: '1950', sort_date: '1950-01-01', partner_id: 'N_gone', status: 'married', assets: [] }] }),
                person('N_c', 'Casey', { relationships: { parents: [{ id: 'N_a', type: 'biological' }, { id: 'N_missing', type: 'biological' }] } }),
            ];
            const gedcom = new GedcomExporter().exportPeople(people);
            expect(gedcom).not.toContain('@N_gone@');
            expect(gedcom).not.toContain('@N_missing@');
            const back = await roundTrip(people);
            const casey = byFirst(back, 'Casey');
            expect(firstNamesOf(back, casey.relationships.parents.map(p => p.id))).toEqual(['Avery']);
        });

        it('keeps a third parent in a family of its own', async () => {
            const back = await roundTrip([
                person('N_a', 'Avery', { sex: 'M' }),
                person('N_b', 'Blake', { sex: 'F' }),
                person('N_d', 'Drew', { sex: 'F' }),
                person('N_c', 'Casey', { relationships: { parents: [
                    { id: 'N_a', type: 'biological' }, { id: 'N_b', type: 'biological' }, { id: 'N_d', type: 'adopted' },
                ] } }),
            ]);
            const casey = byFirst(back, 'Casey');
            expect(firstNamesOf(back, casey.relationships.parents.map(p => p.id))).toEqual(['Avery', 'Blake', 'Drew']);
        });

        it('puts the first partner by id in HUSB for two women and for two men', () => {
            const marriage = (partner: string) => [{ id: `m-${partner}`, type: 'marriage' as const, date: '1950', sort_date: '1950-01-01', partner_id: partner, status: 'married' as const, assets: [] }];
            const gedcom = new GedcomExporter().exportPeople([
                person('N_b', 'Blake', { sex: 'F', events: marriage('N_a') }),
                person('N_a', 'Avery', { sex: 'F' }),
                person('N_d', 'Drew', { sex: 'M', events: marriage('N_c') }),
                person('N_c', 'Casey', { sex: 'M' }),
            ]);
            expect(gedcom).toMatch(/1 HUSB @N_a@\n1 WIFE @N_b@/);
            expect(gedcom).toMatch(/1 HUSB @N_c@\n1 WIFE @N_d@/);
        });

        it('keeps scrapbook indentation', async () => {
            const scrapbook_md = '  Indented start\n- item\n  - nested item\n\n    code block\ntrailing  ';
            const back = await roundTrip([person('N_s', 'Sam', { scrapbook_md })]);
            expect(back[0].scrapbook_md).toBe(scrapbook_md);
        });

        it('escapes @ in values and reads it back', async () => {
            const scrapbook_md = '@N_b mentioned at the reunion; email: a@b.org';
            const people = [person('N_m', 'Mel', {
                scrapbook_md,
                events: [{ id: 'b', type: 'birth', date: '1900', sort_date: '1900-01-01', location: { name: 'Hotel @ Leeds' }, assets: [] }],
            })];
            const gedcom = new GedcomExporter().exportPeople(people);
            expect(gedcom).toContain('1 NOTE @@N_b mentioned at the reunion; email: a@@b.org');
            expect(gedcom).toContain('2 PLAC Hotel @@ Leeds');
            const back = await roundTrip(people);
            expect(back[0].scrapbook_md).toBe(scrapbook_md);
            expect(back[0].events[0].location?.name).toBe('Hotel @ Leeds');
        });

        it('links people to their families and has a submitter and a GEDCOM header date', () => {
            const gedcom = new GedcomExporter().exportPeople([
                person('N_h', 'Harold', { sex: 'M' }),
                person('N_w', 'Wanda', { sex: 'F' }),
                person('N_k', 'Kid', { relationships: { parents: [{ id: 'N_h', type: 'biological' }, { id: 'N_w', type: 'biological' }] } }),
            ]);
            const record = (id: string) => gedcom.slice(gedcom.indexOf(`0 @${id}@ INDI`)).split('\n0 ')[0];
            expect(record('N_k')).toContain('1 FAMC @F1@');
            expect(record('N_h')).toContain('1 FAMS @F1@');
            expect(record('N_w')).toContain('1 FAMS @F1@');
            const head = gedcom.split('\n0 ')[0];
            expect(head).toContain('1 SUBM @SUBM1@');
            expect(head).toMatch(/^1 DATE \d{1,2} (JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC) \d{4}$/m);
            expect(gedcom).toContain('0 @SUBM1@ SUBM\n1 NAME LegacyGraph');
            expectWellFormed(gedcom);
        });
    });
});
