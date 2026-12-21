/** Whether the keydown is in a text field or a rich-text editor, where "/" is typed. */
function inTextField(target: HTMLElement | null): boolean {
    if (!target) return false;
    return target.tagName === 'INPUT'
        || target.tagName === 'TEXTAREA'
        || target.isContentEditable
        || !!target.closest?.('[contenteditable="true"]');
}

/**
 * The Command Palette's global hotkeys (SPECIFICATION.md §6.4): "/" outside text fields and
 * editors, and Cmd+K / Ctrl+K everywhere.
 */
export function isPaletteHotkey(e: KeyboardEvent): boolean {
    // Autofill sends keydown events with no key
    if (typeof e.key !== 'string') return false;
    const mod = e.metaKey || e.ctrlKey;
    if (e.key.toLowerCase() === 'k') return mod && !e.shiftKey && !e.altKey;
    if (e.key === '/') return !mod && !e.altKey && !inTextField(e.target as HTMLElement | null);
    return false;
}
