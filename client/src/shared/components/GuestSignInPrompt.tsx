import { LogIn } from 'lucide-react';
import { Button } from '@/shared/ui/button';
import { PageShell } from '@/shared/components/layout/PageShell';
import { useLoginRequest } from '@/shared/store/loginRequest';

/** Shown to a guest (SPECIFICATION.md §6.14) on a page that needs a signed-in user; `title`
 *  is the page's top bar title. */
export function GuestSignInPrompt({ title, what }: { title: string; what: string }) {
    const requestLogin = useLoginRequest(s => s.request);
    return (
        <PageShell title={title}>
            <div className="p-8 flex flex-col items-center justify-center h-full w-full text-center gap-4">
                <p className="text-2xl font-bold tracking-tight">Sign in to see {what}</p>
                <p className="text-muted-foreground max-w-md">You're browsing as a guest.</p>
                <Button size="lg" onClick={requestLogin}>
                    <LogIn className="h-4 w-4 mr-2" />
                    Sign in
                </Button>
            </div>
        </PageShell>
    );
}
