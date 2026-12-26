import { useState } from 'react';
import { toast } from 'sonner';
import { KeyRound, LogOut } from 'lucide-react';
import { Button } from '@/shared/ui/button';
import { Input } from '@/shared/ui/input';
import { Label } from '@/shared/ui/label';
import { useChangePassword, useLogout, useSession } from '@/shared/api/auth';
import { failureReason } from '@/shared/api/errors';
import { SettingsSection } from '@/features/settings/SettingsSection';

const MIN_PASSWORD_LENGTH = 12;

/** Who is signed in, Sign out (the same action as the navigation's, SPECIFICATION.md §6.8.2),
 *  and changing your own password (any signed-in user: other sessions end, this one stays). */
export function AccountPanel() {
    const { data: session } = useSession();
    const logout = useLogout();
    const changePassword = useChangePassword();
    const [current, setCurrent] = useState('');
    const [next, setNext] = useState('');
    const [repeat, setRepeat] = useState('');
    const [error, setError] = useState<string | null>(null);

    if (!session?.authEnabled || !session.username) return null;

    const submit = (e: React.FormEvent) => {
        e.preventDefault();
        setError(null);
        if (next.length < MIN_PASSWORD_LENGTH) return setError(`The new password must be at least ${MIN_PASSWORD_LENGTH} characters.`);
        if (next !== repeat) return setError('The new passwords do not match.');
        changePassword.mutate({ currentPassword: current, newPassword: next }, {
            onSuccess: () => {
                setCurrent(''); setNext(''); setRepeat('');
                toast.success('Password changed. Your other sessions have been signed out.');
            },
            onError: (err) => setError(failureReason(err, 'Could not change the password.')),
        });
    };

    return (
        <SettingsSection id="account" title="Account" icon={KeyRound}>
            <div className="flex flex-wrap items-center justify-between gap-3">
                <p className="text-sm text-muted-foreground">
                    Signed in as <span className="font-medium text-foreground">{session.username}</span> ({session.role}).
                </p>
                <Button variant="outline" onClick={() => logout.mutate()} disabled={logout.isPending}>
                    <LogOut className="h-4 w-4" /> Sign out
                </Button>
            </div>
            <form onSubmit={submit} className="grid gap-3 max-w-sm" aria-label="Change password">
                <div className="grid gap-1.5">
                    <Label htmlFor="current-password">Current password</Label>
                    <Input id="current-password" type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} />
                </div>
                <div className="grid gap-1.5">
                    <Label htmlFor="new-password">New password</Label>
                    <Input id="new-password" type="password" autoComplete="new-password" value={next} onChange={(e) => setNext(e.target.value)} />
                </div>
                <div className="grid gap-1.5">
                    <Label htmlFor="repeat-password">Repeat new password</Label>
                    <Input id="repeat-password" type="password" autoComplete="new-password" value={repeat} onChange={(e) => setRepeat(e.target.value)} />
                </div>
                {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
                <Button type="submit" className="justify-self-start" disabled={!current || !next || changePassword.isPending}>
                    Change password
                </Button>
            </form>
        </SettingsSection>
    );
}
