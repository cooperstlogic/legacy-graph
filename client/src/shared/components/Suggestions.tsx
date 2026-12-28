import { useState, type KeyboardEvent, type MouseEvent, type ReactNode, type RefObject } from 'react';
import { cn } from '@/shared/lib/cn';
import { yearOf } from '@/shared/lib/dates';
import { useDropdown } from '@/shared/lib/scrollReveal';
import { CustomAvatar } from '@/shared/components/CustomAvatar';

// The list of people or places that drops down from a field (SPECIFICATION.md §6.3.3 Entry
// Fields). Rows are never cut off: what is offered can be read in full before it is picked.

/** For a row's onMouseMove: the browser also reports a mouse at rest when a list opens or scrolls
 *  under it, and that chooses nothing. */
export const whenMoved = (choose: () => void) => (e: MouseEvent) => { if (e.movementX || e.movementY) choose(); };

interface Suggestions<T> {
    listRef: RefObject<HTMLDivElement | null>;
    items: T[];
    activeIndex: number;
    setActiveIndex: (index: number) => void;
    onPick: (item: T) => void;
    /** For the field: the arrow keys choose, Enter picks, Escape closes the list. */
    onKeyDown: (e: KeyboardEvent) => void;
}

/** `text` is the field's, `results` what the items come from. When either changes nothing is chosen:
 *  the list for the text before stays open during a search, and Enter would put its row in place of
 *  what was typed since. */
export function useSuggestions<T>({ open, text, items, results, onPick, onClose }: {
    open: boolean;
    text: string;
    items: T[];
    results: unknown;
    onPick: (item: T) => void;
    onClose: () => void;
}): Suggestions<T> {
    const [active, setActive] = useState<{ text: string; results: unknown; index: number }>({ text, results, index: -1 });
    // Forgotten, not only ignored: deleting what was typed since doesn't choose it again
    if (active.text !== text || active.results !== results) setActive({ text, results, index: -1 });
    const activeIndex = open && active.text === text && active.results === results && active.index < items.length ? active.index : -1;
    const setActiveIndex = (index: number) => setActive({ text, results, index });
    const close = () => { setActiveIndex(-1); onClose(); };
    const listRef = useDropdown<HTMLDivElement>(open, results, close);

    const moveTo = (index: number) => {
        setActiveIndex(index);
        listRef.current?.children[index]?.scrollIntoView({ block: 'nearest' });
    };
    const pick = (item: T) => { setActiveIndex(-1); onPick(item); };

    const onKeyDown = (e: KeyboardEvent) => {
        if (!open) return;
        if (e.key === 'ArrowDown' && items.length > 0) moveTo((activeIndex + 1) % items.length);
        else if (e.key === 'ArrowUp' && items.length > 0) moveTo(activeIndex <= 0 ? items.length - 1 : activeIndex - 1);
        else if (e.key === 'Enter' && activeIndex >= 0) pick(items[activeIndex]);
        else if (e.key === 'Escape') { e.stopPropagation(); close(); }
        else return;
        e.preventDefault();
    };
    return { listRef, items, activeIndex, setActiveIndex, onPick: pick, onKeyDown };
}

const ROW = 'flex w-full items-center gap-2 px-3 py-1.5 text-left text-sm transition-colors';

/** Inside the field's `relative` wrapper. `footer`: a last row that is not one of the items. */
export function SuggestionList<T>({ suggestions, itemKey, children, footer }: {
    suggestions: Suggestions<T>;
    itemKey: (item: T, index: number) => string | number;
    children: (item: T) => ReactNode;
    footer?: { label: ReactNode; onPick: () => void };
}) {
    const { listRef, items, activeIndex, setActiveIndex, onPick } = suggestions;
    return (
        <div
            ref={listRef}
            data-dropdown
            className="absolute inset-x-0 top-full z-50 mt-1 max-h-48 overflow-y-auto overscroll-contain rounded-md border border-border bg-popover shadow-lg ring-1 ring-border/50"
        >
            {items.map((item, i) => (
                <button
                    key={itemKey(item, i)}
                    type="button"
                    className={cn(ROW, i === activeIndex ? 'bg-accent text-accent-foreground' : 'hover:bg-muted/50')}
                    onMouseDown={() => onPick(item)}
                    onMouseMove={whenMoved(() => setActiveIndex(i))}
                >
                    {children(item)}
                </button>
            ))}
            {footer && (
                <button type="button" className={cn(ROW, 'border-t border-border text-primary hover:bg-muted/50')} onMouseDown={footer.onPick}>
                    {footer.label}
                </button>
            )}
        </div>
    );
}

/** A person as the search returns them. */
export interface PersonResult {
    id: string;
    names?: Array<{ first?: string; given?: string; last?: string; surname?: string }>;
    birthDate?: string;
    sex?: string;
}

const nameParts = (p: PersonResult) => ({
    first: p.names?.[0]?.first || p.names?.[0]?.given || '',
    last: p.names?.[0]?.last || p.names?.[0]?.surname || '',
});

export function personResultName(p: PersonResult): string {
    const { first, last } = nameParts(p);
    return `${first} ${last}`.trim() || p.id;
}

/** A person's row: picture, whole name, birth year. */
export function PersonSuggestion({ person }: { person: PersonResult }) {
    const { first, last } = nameParts(person);
    const year = yearOf(person.birthDate);
    return (
        <>
            <CustomAvatar firstName={first} lastName={last} className="h-6 w-6 shrink-0 text-[10px]" sex={person.sex} />
            <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{personResultName(person)}</span>
            {year && <span className="shrink-0 text-xs text-muted-foreground">b. {year}</span>}
        </>
    );
}
