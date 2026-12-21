import { cn } from '@/shared/lib/cn';
import type { StatusState } from '@/shared/lib/navStatus';

const COLORS: Record<StatusState, string> = {
    ready: 'bg-emerald-500',
    loading: 'bg-amber-500 animate-pulse',
    error: 'bg-red-500',
};

/**
 * A coloured dot for the system state (SPECIFICATION.md §6.3.2): green ready, amber loading,
 * red error. With a `label` it is an image named by the state; without one it is decorative
 * (its container gives the state).
 */
export function StatusDot({ state, label, className }: { state: StatusState; label?: string; className?: string }) {
    return (
        <span
            role={label ? 'img' : undefined}
            aria-label={label}
            aria-hidden={label ? undefined : true}
            data-state={state}
            className={cn('inline-block h-2.5 w-2.5 shrink-0 rounded-full', COLORS[state], className)}
        />
    );
}
