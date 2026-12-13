import { create } from 'zustand';

/** A guest asked to sign in: AuthGate shows the login page until they do or go back. */
export const useLoginRequest = create<{ requested: boolean; request: () => void; dismiss: () => void }>(set => ({
    requested: false,
    request: () => set({ requested: true }),
    dismiss: () => set({ requested: false }),
}));
