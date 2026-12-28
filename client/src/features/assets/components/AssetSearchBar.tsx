import { useRef, useState, useEffect } from 'react';
import { useSearch } from '@/shared/api/hooks';
import { PersonSuggestion, SuggestionList, personResultName, useSuggestions, type PersonResult } from '@/shared/components/Suggestions';
import { Badge } from '@/shared/ui/badge';
import { X, Search } from 'lucide-react';

export interface PersonChipData {
    id: string;
    name: string;
}

interface AssetSearchBarProps {
    textValue: string;
    onTextChange: (q: string) => void;
    selectedPeople: PersonChipData[];
    onAddPerson: (id: string, name: string) => void;
    onRemovePerson: (id: string) => void;
}

export function AssetSearchBar({
    textValue,
    onTextChange,
    selectedPeople,
    onAddPerson,
    onRemovePerson,
}: AssetSearchBarProps) {
    const inputRef = useRef<HTMLInputElement>(null);
    const containerRef = useRef<HTMLDivElement>(null);
    const [mentionQuery, setMentionQuery] = useState<string | null>(null);

    // Extract @mention from the current text value
    const mentionMatch = /@(\S*)$/.exec(textValue);
    const currentMentionQuery = mentionMatch ? mentionMatch[1] : null;

    // Sync mentionQuery state with the detected mention
    useEffect(() => {
        setMentionQuery(currentMentionQuery);
    }, [currentMentionQuery]);

    const excludeIds = selectedPeople.map((p) => p.id);

    const { data: searchResults } = useSearch(mentionQuery ?? '', { limit: 8 });
    const candidates: PersonResult[] = mentionQuery !== null
        ? ((searchResults?.people ?? []) as PersonResult[]).filter((p) => !excludeIds.includes(p.id))
        : [];

    const showDropdown = mentionQuery !== null && candidates.length > 0;

    const handleSelect = (p: PersonResult) => {
        const name = personResultName(p);
        // Strip the @<query> from text
        const newText = textValue.replace(/@\S*$/, '').trimEnd();
        onTextChange(newText);
        onAddPerson(p.id, name);
        setMentionQuery(null);
        inputRef.current?.focus();
    };

    const suggestions = useSuggestions<PersonResult>({
        open: showDropdown,
        text: textValue,
        items: candidates,
        results: searchResults,
        onPick: handleSelect,
        onClose: () => setMentionQuery(null),
    });

    const handleInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
        onTextChange(e.target.value);
    };

    const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
        // Backspace on empty text with no mention removes last chip
        if (e.key === 'Backspace' && textValue === '' && selectedPeople.length > 0) {
            onRemovePerson(selectedPeople[selectedPeople.length - 1].id);
            return;
        }

        suggestions.onKeyDown(e);
    };

    return (
        <div
            ref={containerRef}
            className="relative flex-1 max-w-xs"
            onClick={() => inputRef.current?.focus()}
        >
            <div className="flex items-center gap-1 flex-wrap h-8 pointer-coarse:h-auto px-2 rounded-md border border-input bg-background ring-offset-background focus-within:outline-none focus-within:ring-2 focus-within:ring-ring focus-within:ring-offset-2 cursor-text overflow-hidden">
                <Search className="h-3.5 w-3.5 text-muted-foreground shrink-0" />

                {selectedPeople.map((p) => (
                    <Badge
                        key={p.id}
                        variant="secondary"
                        className="text-[10px] px-1.5 py-0 h-5 pointer-coarse:h-auto pointer-coarse:pr-0 gap-0.5 shrink-0"
                    >
                        <span className="max-w-[80px] truncate">{p.name}</span>
                        <button
                            type="button"
                            onClick={(e) => { e.stopPropagation(); onRemovePerson(p.id); }}
                            className="ml-0.5 hover:text-destructive transition-colors"
                            aria-label={`Remove ${p.name}`}
                        >
                            <X className="h-2.5 w-2.5" />
                        </button>
                    </Badge>
                ))}

                <input
                    ref={inputRef}
                    type="text"
                    value={textValue}
                    onChange={handleInputChange}
                    onKeyDown={handleKeyDown}
                    placeholder={selectedPeople.length === 0 ? 'Search or @mention…' : '@mention…'}
                    className="flex-1 min-w-[60px] bg-transparent outline-none placeholder:text-muted-foreground text-base md:text-xs"
                />
            </div>

            {/* @mention dropdown */}
            {showDropdown && (
                <SuggestionList suggestions={suggestions} itemKey={(p) => p.id}>
                    {(p) => <PersonSuggestion person={p} />}
                </SuggestionList>
            )}
        </div>
    );
}
