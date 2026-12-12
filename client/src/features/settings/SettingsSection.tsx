import type { ReactNode } from 'react';
import type { LucideIcon } from 'lucide-react';
import { cn } from '@/shared/lib/cn';

/** A titled Settings section, exposed as a named region. */
export function SettingsSection({ id, title, icon: Icon, action, first, children }: {
    id: string;
    title: string;
    icon: LucideIcon;
    /** Shown at the right of the heading (e.g. a "New Snapshot" button). */
    action?: ReactNode;
    /** The first section on the page has no divider above it. */
    first?: boolean;
    children: ReactNode;
}) {
    const headingId = `${id}-heading`;
    return (
        <section aria-labelledby={headingId} className={cn('space-y-4', !first && 'border-t border-border pt-6')}>
            <div className="flex items-center justify-between gap-2">
                <h2 id={headingId} className="text-lg font-semibold flex items-center gap-2">
                    <Icon className="h-5 w-5" /> {title}
                </h2>
                {action}
            </div>
            {children}
        </section>
    );
}
