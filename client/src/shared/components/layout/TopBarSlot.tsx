import { createContext, useCallback, useContext, useLayoutEffect, useMemo, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

// The top bar's page slot: where PageShell renders the page's back link, title, toolbar and
// actions (SPECIFICATION.md §6.2.2 Page anatomy). Private to the layout: only TopBar and
// PageShell use it, and the root route mounts its provider (client/eslint.config.js forbids
// importing it anywhere else), so no page can portal into the top bar on its own.

interface TopBarSlotContextValue {
    slotEl: HTMLDivElement | null;
    setSlotEl: (el: HTMLDivElement | null) => void;
    /** PageShells mounted now; the top bar shows its fallback title while there are none. */
    shells: number;
    claim: () => () => void;
}

const TopBarSlotContext = createContext<TopBarSlotContextValue>({
    slotEl: null,
    setSlotEl: () => {},
    shells: 0,
    claim: () => () => {},
});

export function TopBarSlotProvider({ children }: { children: ReactNode }) {
    const [slotEl, setSlotEl] = useState<HTMLDivElement | null>(null);
    const [shells, setShells] = useState(0);
    const claim = useCallback(() => {
        setShells(n => n + 1);
        return () => setShells(n => n - 1);
    }, []);
    const value = useMemo(() => ({ slotEl, setSlotEl, shells, claim }), [slotEl, shells, claim]);
    return <TopBarSlotContext.Provider value={value}>{children}</TopBarSlotContext.Provider>;
}

/** For TopBar: registers the slot element, and says whether a PageShell fills it. */
export function useTopBarSlotHost(): { setSlotEl: (el: HTMLDivElement | null) => void; filled: boolean } {
    const { setSlotEl, shells } = useContext(TopBarSlotContext);
    return { setSlotEl, filled: shells > 0 };
}

/** For PageShell: renders its children into the top bar's page slot. */
export function TopBarSlotPortal({ children }: { children: ReactNode }) {
    const { slotEl, claim } = useContext(TopBarSlotContext);
    // Before paint, so the fallback title never flashes over the page's own
    useLayoutEffect(() => claim(), [claim]);
    if (!slotEl) return null;
    return createPortal(children, slotEl);
}
