import { useState, type FormEvent } from 'react';
import { Button } from '@/shared/ui/button';
import { Input } from '@/shared/ui/input';
import { Label } from '@/shared/ui/label';
import { failureReason } from '@/shared/api/errors';
import { useLogin } from '@/shared/api/auth';

/** Full-screen sign-in, shown by AuthGate in place of the app when login is required.
 *  The URL is left alone, so the requested page opens after signing in. */
export function LoginPage({ onContinueAsGuest }: { onContinueAsGuest?: () => void } = {}) {
    const [username, setUsername] = useState('');
    const [password, setPassword] = useState('');
    const login = useLogin();

    function handleSubmit(e: FormEvent) {
        e.preventDefault();
        login.mutate({ username: username.trim(), password });
    }

    return (
        <main className="flex min-h-dvh w-full items-center justify-center bg-muted/20 p-4 pt-[calc(1rem+env(safe-area-inset-top))] pb-[calc(1rem+env(safe-area-inset-bottom))] text-foreground">
            <form
                onSubmit={handleSubmit}
                className="w-full max-w-sm space-y-6 rounded-lg border border-border bg-card p-8 shadow-sm"
            >
                <div className="flex flex-col items-center gap-3 text-center">
                    <img src="/lg.svg" alt="" className="h-12 w-12" />
                    <h1 className="text-xl font-semibold tracking-tight">Sign in to LegacyGraph</h1>
                </div>

                <div className="space-y-2">
                    <Label htmlFor="login-username">Username</Label>
                    <Input
                        id="login-username"
                        autoComplete="username"
                        autoFocus
                        required
                        value={username}
                        onChange={e => setUsername(e.target.value)}
                    />
                </div>

                <div className="space-y-2">
                    <Label htmlFor="login-password">Password</Label>
                    <Input
                        id="login-password"
                        type="password"
                        autoComplete="current-password"
                        required
                        value={password}
                        onChange={e => setPassword(e.target.value)}
                    />
                </div>

                {login.isError && (
                    <p role="alert" className="text-sm text-destructive">
                        {failureReason(login.error, 'Sign-in failed')}
                    </p>
                )}

                <Button type="submit" className="w-full" disabled={login.isPending}>
                    {login.isPending ? 'Signing in…' : 'Sign in'}
                </Button>

                {onContinueAsGuest && (
                    <Button type="button" variant="ghost" className="w-full" onClick={onContinueAsGuest}>
                        Continue as guest
                    </Button>
                )}
            </form>
        </main>
    );
}
