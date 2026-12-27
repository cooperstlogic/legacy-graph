import { useEffect, useState, type Dispatch, type SetStateAction } from 'react';

const kept = new Map<string, unknown>();

/** `useState` that a page finds as it left it when the user comes back to it (a list's filter,
 *  sort and page, SPECIFICATION.md §6.2.2 Back link). In memory: a reload starts afresh. */
export function useKeptState<T>(key: string, initial: T): [T, Dispatch<SetStateAction<T>>] {
    const [value, setValue] = useState<T>(() => (kept.has(key) ? kept.get(key) as T : initial));
    useEffect(() => { kept.set(key, value); }, [key, value]);
    return [value, setValue];
}

/** Signing out: what was searched for doesn't stay behind. */
export const clearKeptState = () => kept.clear();
