import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react';
import type { SlimPersonSummary } from '@/shared/api/people';
import { yearOf } from '@/shared/lib/dates';
import { whenMoved } from '@/shared/components/Suggestions';

interface MentionListProps {
    items: SlimPersonSummary[];
    command: (item: SlimPersonSummary) => void;
}

export interface MentionListHandle {
    onKeyDown: (event: KeyboardEvent) => boolean;
}

function getDisplayName(person: SlimPersonSummary): string {
    const n = person.names?.[0];
    return [n?.first, n?.last].filter(Boolean).join(' ') || person.id;
}

export const MentionList = forwardRef<MentionListHandle, MentionListProps>(
    ({ items, command }, ref) => {
        const [selectedIndex, setSelectedIndex] = useState(0);
        const listRef = useRef<HTMLDivElement>(null);

        const moveTo = (index: number) => {
            setSelectedIndex(index);
            listRef.current?.children[index]?.scrollIntoView({ block: 'nearest' });
        };

        // Reset selection when items change
        useEffect(() => {
            setSelectedIndex(0);
        }, [items]);

        const selectItem = (index: number) => {
            const item = items[index];
            if (item) {
                command(item);
            }
        };

        useImperativeHandle(ref, () => ({
            onKeyDown: ({ key }: KeyboardEvent) => {
                if (key === 'ArrowUp') {
                    moveTo((selectedIndex + items.length - 1) % Math.max(items.length, 1));
                    return true;
                }
                if (key === 'ArrowDown') {
                    moveTo((selectedIndex + 1) % Math.max(items.length, 1));
                    return true;
                }
                if (key === 'Enter') {
                    selectItem(selectedIndex);
                    return true;
                }
                return false;
            },
        }));

        if (!items.length) {
            return (
                <div
                    data-mention-list
                    className="bg-popover border border-border rounded-md shadow-lg p-2 text-xs text-muted-foreground"
                >
                    No people found
                </div>
            );
        }

        return (
            <div
                ref={listRef}
                data-mention-list
                className="bg-popover border border-border rounded-md shadow-lg min-h-0 min-w-[200px] max-h-48 overflow-y-auto overscroll-contain"
            >
                {items.map((person, index) => (
                    <button
                        key={person.id}
                        type="button"
                        className={`w-full text-left px-3 py-1.5 text-xs flex items-center gap-2 transition-colors ${
                            index === selectedIndex
                                ? 'bg-primary/10 text-primary'
                                : 'hover:bg-muted text-foreground'
                        }`}
                        // Focus (and a phone's keyboard) stays in the editor
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => selectItem(index)}
                        onMouseMove={whenMoved(() => setSelectedIndex(index))}
                    >
                        <span className="min-w-0 flex-1 break-words font-medium">{getDisplayName(person)}</span>
                        {yearOf(person.birthDate) && (
                            <span className="text-muted-foreground text-[10px] shrink-0">
                                b. {yearOf(person.birthDate)}
                            </span>
                        )}
                    </button>
                ))}
            </div>
        );
    },
);

MentionList.displayName = 'MentionList';
