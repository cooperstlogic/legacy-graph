import { useState } from 'react';
import { toast } from 'sonner';
import { failureReason } from '@/shared/api/errors';
import { isForbidden } from '@/shared/lib/errorToast';
import { UserPlus, Users, Trash2, KeyRound } from 'lucide-react';
import { Button } from '@/shared/ui/button';
import { Input } from '@/shared/ui/input';
import { Label } from '@/shared/ui/label';
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/shared/ui/dialog';
import {
    useAddUser, useRemoveUser, useSession, useUpdateUser, useUsers, usePermissions, useSetGuestAccess,
    type ManagedUser, type Role,
} from '@/shared/api/auth';

const ROLES: Role[] = ['viewer', 'editor', 'admin'];
const MIN_PASSWORD_LENGTH = 12;
const errorText = (err: unknown) => (failureReason(err, 'Something went wrong.'));

function RoleSelect({ id, value, onChange, disabled, label }: {
    id?: string; value: Role; onChange: (role: Role) => void; disabled?: boolean; label: string;
}) {
    return (
        <select
            id={id}
            aria-label={label}
            value={value}
            disabled={disabled}
            onChange={(e) => onChange(e.target.value as Role)}
            className="h-8 rounded-md border border-input bg-background px-2 text-base disabled:opacity-50 md:text-sm"
        >
            {ROLES.map((r) => <option key={r} value={r}>{r}</option>)}
        </select>
    );
}

/** Admin-only: list users, add, change role, reset password, remove. */
export function UsersPanel() {
    const { data: session } = useSession();
    const { isAdmin } = usePermissions();
    const enabled = !!session?.authEnabled && !!session.username && isAdmin;
    const { data: users, isLoading } = useUsers(enabled);
    const updateUser = useUpdateUser();
    const removeUser = useRemoveUser();
    const setGuestAccess = useSetGuestAccess();
    const [adding, setAdding] = useState(false);
    const [resetting, setResetting] = useState<ManagedUser | null>(null);
    const [removing, setRemoving] = useState<ManagedUser | null>(null);

    if (!enabled) return null;

    const changeRole = (user: ManagedUser, role: Role) => updateUser.mutate({ username: user.username, role }, {
        onSuccess: () => toast.success(`${user.username} is now ${role === 'viewer' ? 'a' : 'an'} ${role}. Their sessions were signed out.`),
        onError: (err) => { if (!isForbidden(err)) toast.error(errorText(err)); },
    });

    return (
        <div className="space-y-4 border-t border-border pt-6">
            <div className="flex items-center justify-between">
                <h2 className="text-lg font-semibold flex items-center gap-2">
                    <Users className="h-5 w-5" /> Users
                </h2>
                <Button size="sm" variant="outline" className="gap-1.5" onClick={() => setAdding(true)}>
                    <UserPlus className="h-4 w-4" /> Add user
                </Button>
            </div>
            <p className="text-xs text-muted-foreground">
                Viewers can only read. Editors can create and edit. Admins can also replace-import, rebuild,
                delete people and asset files, and manage users.
            </p>
            <label className="flex items-start gap-2 text-sm">
                <input
                    type="checkbox"
                    className="mt-0.5 h-4 w-4 accent-primary"
                    checked={session?.guestAccess === true}
                    disabled={setGuestAccess.isPending}
                    onChange={(e) => {
                        const enabled = e.target.checked;
                        setGuestAccess.mutate(enabled, {
                            onSuccess: () => toast.success(enabled ? 'Guests can now browse without signing in.' : 'Guest access is off.'),
                            onError: (err) => { if (!isForbidden(err)) toast.error(errorText(err)); },
                        });
                    }}
                />
                <span>
                    <span className="font-medium">Guest access</span>
                    <span className="block text-xs text-muted-foreground">
                        Anyone who can reach this server can browse the tree read-only without signing in.
                        People and stories marked private, and their files, stay hidden.
                    </span>
                </span>
            </label>
            {isLoading ? <p className="text-sm text-muted-foreground">Loading…</p> : (
                <ul className="divide-y divide-border rounded-lg border border-border" aria-label="Users">
                    {(users ?? []).map((user) => {
                        const isMe = user.username === session?.username;
                        return (
                            <li key={user.username} className="flex items-center gap-3 p-3" data-username={user.username}>
                                <div className="flex-1 min-w-0">
                                    <div className="text-sm font-medium truncate">{user.username}{isMe && ' (you)'}</div>
                                    {user.email && <div className="text-xs text-muted-foreground truncate">{user.email}</div>}
                                </div>
                                <RoleSelect
                                    label={`Role for ${user.username}`}
                                    value={user.role}
                                    disabled={isMe || updateUser.isPending}
                                    onChange={(role) => changeRole(user, role)}
                                />
                                {/* Your own password changes under Account, which asks for the current one */}
                                <Button size="icon" variant="ghost" className="h-8 w-8" aria-label={`Reset password for ${user.username}`} disabled={isMe} onClick={() => setResetting(user)}>
                                    <KeyRound className="h-4 w-4" />
                                </Button>
                                <Button size="icon" variant="ghost" className="h-8 w-8 hover:text-destructive" aria-label={`Remove ${user.username}`} disabled={isMe} onClick={() => setRemoving(user)}>
                                    <Trash2 className="h-4 w-4" />
                                </Button>
                            </li>
                        );
                    })}
                </ul>
            )}

            <AddUserDialog open={adding} onOpenChange={setAdding} />
            <ResetPasswordDialog user={resetting} onClose={() => setResetting(null)} />

            <Dialog open={!!removing} onOpenChange={(o) => !o && setRemoving(null)}>
                <DialogContent size="fit">
                    <DialogHeader>
                        <DialogTitle>Remove {removing?.username}?</DialogTitle>
                        <DialogDescription>They will be signed out at once and can no longer sign in. Their past edits stay in the history.</DialogDescription>
                    </DialogHeader>
                    <DialogFooter>
                        <Button variant="outline" onClick={() => setRemoving(null)}>Cancel</Button>
                        <Button variant="destructive" disabled={removeUser.isPending} onClick={() => {
                            const user = removing!;
                            removeUser.mutate(user.username, {
                                onSuccess: () => { toast.success(`Removed ${user.username}.`); setRemoving(null); },
                                onError: (err) => { if (!isForbidden(err)) toast.error(errorText(err)); },
                            });
                        }}>Remove</Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>
        </div>
    );
}

function AddUserDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
    const addUser = useAddUser();
    const [username, setUsername] = useState('');
    const [password, setPassword] = useState('');
    const [email, setEmail] = useState('');
    const [role, setRole] = useState<Role>('editor');
    const [error, setError] = useState<string | null>(null);

    const close = () => {
        setUsername(''); setPassword(''); setEmail(''); setRole('editor'); setError(null);
        onOpenChange(false);
    };
    const submit = (e: React.FormEvent) => {
        e.preventDefault();
        if (password.length < MIN_PASSWORD_LENGTH) return setError(`The password must be at least ${MIN_PASSWORD_LENGTH} characters.`);
        addUser.mutate({ username: username.trim(), password, role, ...(email.trim() ? { email: email.trim() } : {}) }, {
            onSuccess: () => { toast.success(`Added ${username.trim()}.`); close(); },
            onError: (err) => setError(errorText(err)),
        });
    };

    return (
        <Dialog open={open} onOpenChange={(o) => (o ? onOpenChange(true) : close())}>
            <DialogContent>
                <form onSubmit={submit} className="contents">
                    <DialogHeader>
                        <DialogTitle>Add user</DialogTitle>
                        <DialogDescription>They can sign in right away with this password.</DialogDescription>
                    </DialogHeader>
                    <DialogBody className="space-y-3">
                        <div className="grid gap-1.5">
                            <Label htmlFor="new-user-name">Username</Label>
                            <Input id="new-user-name" autoComplete="off" value={username} onChange={(e) => setUsername(e.target.value)} />
                        </div>
                        <div className="grid gap-1.5">
                            <Label htmlFor="new-user-password">Password</Label>
                            <Input id="new-user-password" type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} />
                        </div>
                        <div className="grid gap-1.5">
                            <Label htmlFor="new-user-email">Email (optional, for git history)</Label>
                            <Input id="new-user-email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} />
                        </div>
                        <div className="grid gap-1.5">
                            <Label htmlFor="new-user-role">Role</Label>
                            <RoleSelect id="new-user-role" label="Role" value={role} onChange={setRole} />
                        </div>
                        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
                    </DialogBody>
                    <DialogFooter>
                        <Button type="button" variant="outline" onClick={close}>Cancel</Button>
                        <Button type="submit" disabled={!username.trim() || !password || addUser.isPending}>Add user</Button>
                    </DialogFooter>
                </form>
            </DialogContent>
        </Dialog>
    );
}

function ResetPasswordDialog({ user, onClose }: { user: ManagedUser | null; onClose: () => void }) {
    const updateUser = useUpdateUser();
    const [password, setPassword] = useState('');
    const [error, setError] = useState<string | null>(null);
    const close = () => { setPassword(''); setError(null); onClose(); };
    const submit = (e: React.FormEvent) => {
        e.preventDefault();
        if (!user) return;
        if (password.length < MIN_PASSWORD_LENGTH) return setError(`The password must be at least ${MIN_PASSWORD_LENGTH} characters.`);
        updateUser.mutate({ username: user.username, password }, {
            onSuccess: () => { toast.success(`Password reset for ${user.username}. Their sessions were signed out.`); close(); },
            onError: (err) => setError(errorText(err)),
        });
    };
    return (
        <Dialog open={!!user} onOpenChange={(o) => !o && close()}>
            <DialogContent>
                <form onSubmit={submit} className="contents">
                    <DialogHeader>
                        <DialogTitle>Reset password for {user?.username}</DialogTitle>
                        <DialogDescription>Their current sessions end; give them the new password.</DialogDescription>
                    </DialogHeader>
                    <DialogBody className="space-y-3">
                        <div className="grid gap-1.5">
                            <Label htmlFor="reset-password">New password</Label>
                            <Input id="reset-password" type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} />
                        </div>
                        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
                    </DialogBody>
                    <DialogFooter>
                        <Button type="button" variant="outline" onClick={close}>Cancel</Button>
                        <Button type="submit" disabled={!password || updateUser.isPending}>Reset password</Button>
                    </DialogFooter>
                </form>
            </DialogContent>
        </Dialog>
    );
}
