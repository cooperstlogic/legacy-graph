import { useEffect, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { authGateView, installUnauthorizedReporting, useLogout, useSession, SESSION_QUERY_KEY } from '@/shared/api/auth';
import { toast } from 'sonner';
import { LoginPage } from './LoginPage';
import { useLoginRequest } from '@/shared/store/loginRequest';

let reportingInstalled = false;

/**
 * Renders the app only when it may be used: auth is off on the server, the user is
 * signed in, or guest access is on (read-only, until the guest asks to sign in).
 * Otherwise shows the login page. Any 401 from the API (an expired session)
 * re-checks the session, which brings the login page back; any 403 shows a toast.
 */
export function AuthGate({ children }: { children: ReactNode }) {
    const queryClient = useQueryClient();
    const session = useSession();
    const { requested: loginRequested, dismiss } = useLoginRequest();
    const logout = useLogout("Can't reach the server. Try again in a moment.");

    useEffect(() => {
        if (reportingInstalled) return;
        reportingInstalled = true;
        installUnauthorizedReporting(
            () => { void queryClient.invalidateQueries({ queryKey: SESSION_QUERY_KEY }); },
            // The role may have changed since the page loaded: re-check it too.
            () => {
                toast.error("You don't have permission to do that.", { id: 'forbidden' });
                void queryClient.invalidateQueries({ queryKey: SESSION_QUERY_KEY });
            },
        );
    }, [queryClient]);

    if (session.isPending) return null;
    // If the check itself fails (server down), fall through to the app, whose own
    // error states explain it; a real 401 is still caught on the next request.
    const view = authGateView(session.data, loginRequested);
    if (view === 'login') return <LoginPage />;
    if (view === 'login-or-guest') {
        // An ended session's cookie would make every guest request a 401: sign out first,
        // which clears it, and the session check then comes back as a guest's.
        const continueAsGuest = session.data?.sessionExpired
            ? () => { dismiss(); logout.mutate(); }
            : dismiss;
        return <LoginPage onContinueAsGuest={continueAsGuest} />;
    }
    return <>{children}</>;
}
