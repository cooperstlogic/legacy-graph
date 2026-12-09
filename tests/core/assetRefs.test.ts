// Inline asset references in story bodies (SPECIFICATION.md §7.3)
import { describe, it, expect } from 'vitest';
import { inlineAssetNames, removeInlineAsset } from '../../src/core/assetRefs';

describe('inlineAssetNames', () => {
    it('finds Markdown images and links to /assets/', () => {
        expect(inlineAssetNames('![a](/assets/a.jpg) and [b](/assets/b.pdf "title")')).toEqual(['a.jpg', 'b.pdf']);
    });

    it('finds HTML <img src> references', () => {
        expect(inlineAssetNames('<img src="/assets/c.png"> <img alt=x src=\'/assets/d.png\' />')).toEqual(['c.png', 'd.png']);
    });

    it('finds reference-style link definitions', () => {
        expect(inlineAssetNames('![e][1]\n\n[1]: /assets/e.jpg')).toEqual(['e.jpg']);
    });

    it('ignores /assets/ paths on other hosts', () => {
        expect(inlineAssetNames('![x](https://cdn.example.org/assets/IMG_1.jpg) <img src="//host/assets/y.jpg">')).toEqual([]);
    });

    it('reads angle-bracket destinations with spaces', () => {
        expect(inlineAssetNames('![x](</assets/my photo.jpg>)')).toEqual(['my photo.jpg']);
    });

    it('reads escaped and balanced parentheses', () => {
        expect(inlineAssetNames('![x](/assets/img\\(1\\).jpg) ![y](/assets/img(2).jpg)')).toEqual(['img(1).jpg', 'img(2).jpg']);
    });

    it('decodes percent-encoding and drops query and fragment', () => {
        expect(inlineAssetNames('![x](/assets/my%20photo.jpg?w=200#top)')).toEqual(['my photo.jpg']);
    });
});

describe('removeInlineAsset', () => {
    it('removes images of that file and keeps the rest', () => {
        const body = 'Intro\n\n![a](/assets/a.jpg)\n\n![b](/assets/b.jpg)\n\n<img src="/assets/a.jpg">\n\nEnd';
        expect(removeInlineAsset(body, 'a.jpg')).toBe('Intro\n\n![b](/assets/b.jpg)\n\nEnd');
    });

    it('leaves a body without the file unchanged', () => {
        const body = 'See ![b](/assets/b.jpg)\n';
        expect(removeInlineAsset(body, 'a.jpg')).toBe(body);
    });
});
