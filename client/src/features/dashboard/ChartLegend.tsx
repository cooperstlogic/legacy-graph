import { useId, type ReactNode } from 'react';
import { ChevronDown, ChevronUp } from 'lucide-react';

interface ChartLegendProps {
    title: string;
    open: boolean;
    onOpenChange: (open: boolean) => void;
    /** Above a chart that an open preview has put above the page (the force graph). A click on it
     *  is then one on the chart, which closes the preview, as in the other charts. */
    raised?: boolean;
    children: ReactNode;
}

/** A chart's legend, in its bottom right corner: a button that shows and hides the entries,
 *  through which the chart can still be moved and zoomed. */
export function ChartLegend({ title, open, onOpenChange, raised, children }: ChartLegendProps) {
    const id = useId();
    const Chevron = open ? ChevronDown : ChevronUp;
    return (
        <div className={`pointer-events-none absolute bottom-3 right-3 ${raised ? 'z-[26]' : 'z-10'} rounded-lg border border-border bg-card/90 text-xs backdrop-blur-sm`}>
            <button
                type="button"
                aria-expanded={open}
                aria-controls={open ? id : undefined}
                onClick={() => onOpenChange(!open)}
                className={`${raised ? '' : 'pointer-events-auto'} flex h-8 w-full items-center justify-between gap-2 rounded-lg px-3 font-mono text-[10px] uppercase tracking-wider text-muted-foreground transition-colors hover:text-foreground`}
            >
                {title}
                <Chevron className="h-3 w-3" aria-hidden />
            </button>
            {open && <div id={id} className="space-y-1.5 px-3 pb-2">{children}</div>}
        </div>
    );
}
