import { useState, useEffect } from 'react';
import { UserPlus } from 'lucide-react';
import { useSearch } from '@/shared/api/hooks';
import { Input } from '@/shared/ui/input';
import { PersonSuggestion, SuggestionList, personResultName, useSuggestions, type PersonResult } from '@/shared/components/Suggestions';

interface PersonSearchComboboxProps {
    onSelect: (id: string, name: string) => void;
    /** For a field that holds one person: it keeps showing the name picked, and this is called once
     *  other text is typed, which no longer names them. Without it, the field empties for the next
     *  person. */
    onClear?: () => void;
    /** With `onClear`: the text to show when the person is chosen elsewhere (just created). */
    name?: string;
    /** Offers to create a person with the name typed. */
    onCreateNew?: (name: string) => void;
    excludeIds?: string[];
    placeholder?: string;
    className?: string;
    autoFocus?: boolean;
}

export function PersonSearchCombobox({
    onSelect,
    onClear,
    name = '',
    onCreateNew,
    excludeIds = [],
    placeholder = 'Search people…',
    className,
    autoFocus,
}: PersonSearchComboboxProps) {
    const [query, setQuery] = useState(name);
    const [debouncedQuery, setDebouncedQuery] = useState('');
    const [showDropdown, setShowDropdown] = useState(false);

    useEffect(() => {
        setQuery(name);
    }, [name]);

    useEffect(() => {
        const t = setTimeout(() => setDebouncedQuery(query), 300);
        return () => clearTimeout(t);
    }, [query]);

    const { data: searchResults } = useSearch(debouncedQuery, { limit: 8 });
    const people = ((searchResults?.people ?? []) as PersonResult[]).filter((p) => !excludeIds.includes(p.id));
    const open = showDropdown && !!debouncedQuery && (people.length > 0 || !!onCreateNew);
    const suggestions = useSuggestions<PersonResult>({
        open,
        text: query,
        items: people,
        results: searchResults,
        onPick: (p) => {
            onSelect(p.id, personResultName(p));
            setQuery(onClear ? personResultName(p) : '');
            setShowDropdown(false);
        },
        onClose: () => setShowDropdown(false),
    });

    return (
        <div className={`relative ${className ?? ''}`}>
            <Input
                placeholder={placeholder}
                value={query}
                onChange={(e) => { onClear?.(); setQuery(e.target.value); setShowDropdown(true); }}
                onFocus={() => setShowDropdown(true)}
                onBlur={() => setTimeout(() => setShowDropdown(false), 150)}
                onKeyDown={suggestions.onKeyDown}
                className="md:h-8"
                autoFocus={autoFocus}
            />
            {open && (
                <SuggestionList
                    suggestions={suggestions}
                    itemKey={(p) => p.id}
                    footer={onCreateNew && {
                        label: <><UserPlus className="h-4 w-4 shrink-0" /><span className="min-w-0 [overflow-wrap:anywhere]">Create &ldquo;{debouncedQuery}&rdquo;</span></>,
                        onPick: () => { onCreateNew(debouncedQuery); setShowDropdown(false); },
                    }}
                >
                    {(p) => <PersonSuggestion person={p} />}
                </SuggestionList>
            )}
        </div>
    );
}
