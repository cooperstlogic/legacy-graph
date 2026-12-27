import { beforeEach, describe, expect, it } from 'vitest';
import { clearTrail, nameLocation, previousPage, recordLocation, startTrail } from './navTrail';

const at = (index: number, href: string, key = `k${index}`) => ({ href, pathname: href.split('?')[0], state: { __TSR_index: index, __TSR_key: key } });
const go = (index: number, href: string, title: string) => {
    recordLocation(at(index, href), 'PUSH');
    nameLocation(index, href.split('?')[0], title);
};

describe('navTrail', () => {
    beforeEach(() => { clearTrail(); startTrail(at(0, '/')); nameLocation(0, '/', 'Graph'); });

    it('knows the page before, with its address and title', () => {
        go(1, '/map?t=1850', 'Map');
        go(2, '/people/a', 'Ada');
        expect(previousPage(2, '/people/a')).toEqual({ href: '/map?t=1850', title: 'Map', steps: 1 });
        expect(previousPage(0, '/')).toBeNull();
    });

    it('skips the same page in another state, and the form of a new story', () => {
        go(1, '/stories/new?person=a', 'New Story');
        go(2, '/stories/s', 'Mill');
        go(3, '/stories/s?mode=edit', 'Mill');
        expect(previousPage(3, '/stories/s')).toEqual({ href: '/', title: 'Graph', steps: 3 });
    });

    it('forgets the pages ahead when a new one is opened, and keeps them when going back', () => {
        go(1, '/people/a', 'Ada');
        go(2, '/people/b', 'Ben');
        recordLocation(at(1, '/people/a'), 'BACK');
        expect(previousPage(2, '/people/b')?.title).toBe('Ada');
        go(1, '/people/c', 'Cy');
        go(2, '/people/d', 'Di');
        expect(previousPage(2, '/people/d')?.title).toBe('Cy');
    });

    it('follows a replaced address, keeping its title', () => {
        go(1, '/map', 'Map');
        recordLocation(at(1, '/map?t=1850', 'k1b'), 'REPLACE');
        go(2, '/people/a', 'Ada');
        expect(previousPage(2, '/people/a')).toMatchObject({ href: '/map?t=1850', title: 'Map' });
    });

    it('knows a page whose address has other letters', () => {
        recordLocation(at(1, '/people/N_j%C3%B3n'), 'PUSH');
        nameLocation(1, '/people/N_jón', 'Jón');
        go(2, '/people/b', 'Ben');
        expect(previousPage(2, '/people/b')).toMatchObject({ href: '/people/N_j%C3%B3n', title: 'Jón' });
    });

    it('starting again keeps the trail only on a page of it', () => {
        go(1, '/people/a', 'Ada');
        startTrail(at(1, '/people/a'));
        expect(previousPage(1, '/people/a')?.title).toBe('Graph');
        startTrail(at(1, '/people/a', 'another'));
        expect(previousPage(1, '/people/a')).toBeNull();
    });
});
