import { createLazyFileRoute } from '@tanstack/react-router';
import { SettingsPage } from '@/features/settings/SettingsPage';
import { useIsGuest } from '@/shared/api/auth';
import { GuestSignInPrompt } from '@/shared/components/GuestSignInPrompt';

export const Route = createLazyFileRoute('/settings')({
    component: SettingsRoute,
});

/** Settings is for signed-in users: a guest is asked to sign in (SPECIFICATION.md §6.14). */
function SettingsRoute() {
    return useIsGuest() ? <GuestSignInPrompt title="Settings" what="settings" /> : <SettingsPage />;
}
