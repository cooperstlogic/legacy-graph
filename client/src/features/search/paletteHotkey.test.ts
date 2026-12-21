import { describe, it, expect } from 'vitest';
import { isPaletteHotkey } from './paletteHotkey';

/** A keydown as the handler sees it; target is a plain element unless given. */
function key(init: Partial<KeyboardEvent> & { key: string }, target: Partial<HTMLElement> = {}) {
    const el = {
        tagName: 'DIV',
        isContentEditable: false,
        closest: () => null,
        ...target,
    } as unknown as HTMLElement;
    return { metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, ...init, target: el } as KeyboardEvent;
}

const input = { tagName: 'INPUT' } as Partial<HTMLElement>;
const textarea = { tagName: 'TEXTAREA' } as Partial<HTMLElement>;
const editor = { tagName: 'P', closest: (s: string) => (s === '[contenteditable="true"]' ? ({} as Element) : null) } as Partial<HTMLElement>;

describe('isPaletteHotkey (SPECIFICATION.md §6.4 Trigger)', () => {
    it('opens on "/" outside text fields and editors', () => {
        expect(isPaletteHotkey(key({ key: '/' }))).toBe(true);
        expect(isPaletteHotkey(key({ key: '/' }, input))).toBe(false);
        expect(isPaletteHotkey(key({ key: '/' }, textarea))).toBe(false);
        expect(isPaletteHotkey(key({ key: '/' }, { isContentEditable: true }))).toBe(false);
        expect(isPaletteHotkey(key({ key: '/' }, editor))).toBe(false);
    });

    it('opens on Cmd+K and Ctrl+K everywhere, text fields and editors included', () => {
        for (const mod of [{ metaKey: true }, { ctrlKey: true }]) {
            expect(isPaletteHotkey(key({ key: 'k', ...mod }))).toBe(true);
            expect(isPaletteHotkey(key({ key: 'K', ...mod }))).toBe(true);   // Caps Lock
            expect(isPaletteHotkey(key({ key: 'k', ...mod }, input))).toBe(true);
            expect(isPaletteHotkey(key({ key: 'k', ...mod }, editor))).toBe(true);
        }
    });

    it('ignores K without Cmd or Ctrl, and Cmd/Ctrl+K with Shift or Alt', () => {
        expect(isPaletteHotkey(key({ key: 'k' }))).toBe(false);
        expect(isPaletteHotkey(key({ key: 'k', metaKey: true, shiftKey: true }))).toBe(false);
        expect(isPaletteHotkey(key({ key: 'k', ctrlKey: true, altKey: true }))).toBe(false);
    });

    it('ignores "/" with Cmd or Ctrl (browser and editor shortcuts)', () => {
        expect(isPaletteHotkey(key({ key: '/', metaKey: true }))).toBe(false);
        expect(isPaletteHotkey(key({ key: '/', ctrlKey: true }))).toBe(false);
        expect(isPaletteHotkey(key({ key: '/', metaKey: true, altKey: true }))).toBe(false);
    });

    it('opens on "/" typed with Option or AltGr (some keyboard layouts type it that way)', () => {
        expect(isPaletteHotkey(key({ key: '/', altKey: true }))).toBe(true);                    // Option, Alt
        expect(isPaletteHotkey(key({ key: '/', ctrlKey: true, altKey: true }))).toBe(true);     // AltGr on Windows
        expect(isPaletteHotkey(key({ key: '/', ctrlKey: true, altKey: true }, input))).toBe(false);
    });

    it('ignores keydown events with no key (browser autofill sends them)', () => {
        const autofill = key({ key: undefined as unknown as string });
        expect(() => isPaletteHotkey(autofill)).not.toThrow();
        expect(isPaletteHotkey(autofill)).toBe(false);
    });
});
