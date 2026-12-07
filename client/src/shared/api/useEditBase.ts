import { useCallback, useEffect, useRef } from 'react';
import { advanceBase, onWrite, type EntityKind } from './versions';

/**
 * Base version for a long-lived editor (Story Editor, Notebook; SPECIFICATION.md §5.5).
 *
 * `reset(version)` when editing starts. The base then follows this tab's own writes to the
 * entity (saves, uploads, unlinks) when they were built on it, but never a refetch of
 * someone else's change, so the editor's next save conflicts instead of overwriting it.
 * `getId` returns the entity's current id (a new story only gets one when first saved).
 */
export function useEditBase(kind: EntityKind, getId: () => string | null) {
    const base = useRef<string | null>(null);
    const getIdRef = useRef(getId);
    useEffect(() => { getIdRef.current = getId; });

    useEffect(() => onWrite((event) => {
        if (event.kind === kind && event.id === getIdRef.current()) {
            base.current = advanceBase(base.current, event);
        }
    }), [kind]);

    const get = useCallback(() => base.current, []);
    const reset = useCallback((version: string | null | undefined) => { base.current = version ?? null; }, []);
    return { get, reset };
}
