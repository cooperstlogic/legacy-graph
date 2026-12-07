import { useEffect, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { installUnauthorizedReporting, useSession, SESSION_QUERY_KEY } from '@/shared/api/auth';
import { toast } from 'sonner';
import { LoginPage } from './LoginPage';

let reportingInstalled = false;

/**
 * Renders the app only when it may be used: auth is off on the server, or the user is
 * signed in. Otherwise shows the login page. Any 401 from the API (an expired session)
 * re-checks the session, which brings the login page back; any 403 shows a toast.
 */
export function AuthGate({ children }: { children: ReactNode }) {
    const queryClient = useQueryClient();
    const session = useSession();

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
    if (session.data?.authEnabled && !session.data.username) return <LoginPage />;
    return <>{children}</>;
}
