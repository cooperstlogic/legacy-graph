import { useState, useEffect } from 'react';
import { WrappingInput } from '@/shared/ui/wrapping-input';
import { SuggestionList, useSuggestions } from '@/shared/components/Suggestions';
import { usePlacesSearch } from '@/shared/api/hooks';
import type { Place } from '@/shared/api/people';
import { formatPlaceDisplay, formatCoordinates, placeRegion } from '@/shared/lib/places';

export interface PlaceSearchComboboxProps {
    value: string;
    onChange: (query: string) => void;
    onSelect?: (place: Place) => void;
    /** Called when the user presses Escape with no dropdown visible, signalling intent to dismiss the combobox entirely */
    onDismiss?: () => void;
    /** Pre-populate with an existing Place so coordinates show immediately */
    initialPlace?: Place | null;
    /** Debounce delay in ms (default 350) */
    debounceMs?: number;
    /** Input placeholder (default "City, Country") */
    placeholder?: string;
    /** 'sm': smaller text from md up, for narrow panels. */
    size?: 'sm' | 'default';
    /** Auto-focus the input */
    autoFocus?: boolean;
}

/** A place, typed freely or picked from the places found. As wide as what it is in; a long place
 *  wraps. The picked place's coordinates are below it. */
export function PlaceSearchCombobox({
    value,
    onChange,
    onSelect,
    onDismiss,
    initialPlace,
    debounceMs = 350,
    placeholder = 'City, Country',
    size = 'default',
    autoFocus,
}: PlaceSearchComboboxProps) {
    const [debouncedQuery, setDebouncedQuery] = useState('');
    const [showDropdown, setShowDropdown] = useState(false);
    const [selectedPlace, setSelectedPlace] = useState<Place | null>(initialPlace ?? null);

    // Sync when parent provides a new initial place (e.g. dialog reopened with different event)
    useEffect(() => {
        setSelectedPlace(initialPlace ?? null);
    }, [initialPlace]);

    useEffect(() => {
        const t = setTimeout(() => setDebouncedQuery(value), debounceMs);
        return () => clearTimeout(t);
    }, [value, debounceMs]);

    const { data: places } = usePlacesSearch(debouncedQuery);
    const open = showDropdown && debouncedQuery.length >= 2 && !!places?.length;
    const suggestions = useSuggestions<Place>({
        open,
        text: value,
        items: places ?? [],
        results: places,
        onPick: (place) => {
            onChange(formatPlaceDisplay(place));
            setSelectedPlace(place);
            onSelect?.(place);
            setShowDropdown(false);
        },
        onClose: () => setShowDropdown(false),
    });

    const coordinates = formatCoordinates(selectedPlace);

    return (
        <div className="space-y-1">
            <div className="relative">
                <WrappingInput
                    placeholder={placeholder}
                    value={value}
                    onChange={(query) => { onChange(query); setSelectedPlace(null); setShowDropdown(true); }}
                    onFocus={() => setShowDropdown(true)}
                    onBlur={() => setTimeout(() => setShowDropdown(false), 150)}
                    onKeyDown={(e) => {
                        suggestions.onKeyDown(e);
                        if (e.key === 'Escape' && !open) {
                            e.preventDefault();
                            e.stopPropagation();
                            onDismiss?.();
                        }
                    }}
                    className={size === 'sm' ? 'md:text-xs' : undefined}
                    autoFocus={autoFocus}
                />
                {open && (
                    <SuggestionList suggestions={suggestions} itemKey={(_, i) => i}>
                        {(place) => (
                            <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                                {place.name}
                                {placeRegion(place) && <span className="block text-xs text-muted-foreground">{placeRegion(place)}</span>}
                            </span>
                        )}
                    </SuggestionList>
                )}
            </div>
            {!!coordinates && <p className="text-xs text-green-600 dark:text-green-400">{coordinates}</p>}
        </div>
    );
}
