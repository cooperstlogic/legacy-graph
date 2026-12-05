import { useEffect, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { installUnauthorizedReporting, useSession, SESSION_QUERY_KEY } from '@/shared/api/auth';
import { LoginPage } from './LoginPage';

let reportingInstalled = false;

/**
 * Renders the app only when it may be used: auth is off on the server, or the user is
 * signed in. Otherwise shows the login page. Any 401 from the API (an expired session)
 * re-checks the session, which brings the login page back.
 */
export function AuthGate({ children }: { children: ReactNode }) {
    const queryClient = useQueryClient();
    const session = useSession();

    useEffect(() => {
        if (reportingInstalled) return;
        reportingInstalled = true;
        installUnauthorizedReporting(() => {
            void queryClient.invalidateQueries({ queryKey: SESSION_QUERY_KEY });
        });
    }, [queryClient]);

    if (session.isPending) return null;
    // If the check itself fails (server down), fall through to the app, whose own
    // error states explain it; a real 401 is still caught on the next request.
    if (session.data?.authEnabled && !session.data.username) return <LoginPage />;
    return <>{children}</>;
}
