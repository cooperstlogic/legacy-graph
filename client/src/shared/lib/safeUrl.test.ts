import { describe, it, expect } from 'vitest';
import { safeImageSrc } from './safeUrl';

describe('safeImageSrc', () => {
    it.each([
        '/assets/photo.jpg',
        'assets/photo.jpg',
        './photo.jpg',
        'https://example.com/a.png',
        'http://example.com/a.png',
        'blob:http://localhost:5173/0b1c',
        'data:image/png;base64,iVBORw0KGgo=',
        'data:image/jpeg;base64,/9j/4AAQ',
        '',
    ])('keeps %s', (url) => {
        expect(safeImageSrc(url)).toBe(url);
    });

    it.each([
        "javascript:window.__xss('x')",
        'JaVaScRiPt:alert(1)',
        '  javascript:alert(1)',
        'java\tscript:alert(1)',
        'vbscript:msgbox(1)',
        'data:text/html,<script>alert(1)</script>',
        'data:image/svg+xml,<svg onload=alert(1)>',
        'file:///etc/passwd',
    ])('drops %s', (url) => {
        expect(safeImageSrc(url)).toBe('');
    });
});
