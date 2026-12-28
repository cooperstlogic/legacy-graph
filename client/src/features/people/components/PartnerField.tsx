import { useState } from 'react';
import { usePerson } from '@/shared/api/hooks';
import { deriveName } from '@/shared/components/PersonChip';
import { PersonSearchCombobox } from '@/shared/components/PersonSearchCombobox';
import { Input } from '@/shared/ui/input';

/**
 * The partner of a marriage, divorce or engagement (SPECIFICATION.md §6.5.5). Starts with the
 * partner it is given; once other text is typed, nobody is picked.
 */
export function PartnerField({ personId, partnerId, onChange, shared }: {
    personId: string;
    partnerId: string;
    onChange: (id: string) => void;
    /** The event is saved on the partner's page too. */
    shared: boolean;
}) {
    // The name shown at first. Later picks are shown by the field itself
    const [firstId] = useState(partnerId);
    const first = usePerson(firstId);
    const { data: partner } = usePerson(partnerId);

    return (
        <div className="space-y-1">
            <label className="text-xs font-medium">
                Partner <span className="text-destructive">*</span>
            </label>
            {first.isLoading ? <Input disabled placeholder="Loading…" className="md:h-8" /> : (
                <PersonSearchCombobox
                    name={first.data ? deriveName(first.data) : ''}
                    onSelect={onChange}
                    onClear={() => onChange('')}
                    excludeIds={[personId]}
                />
            )}
            {shared && partner && (
                <p className="text-xs text-muted-foreground">Also saved on {deriveName(partner)}&rsquo;s page.</p>
            )}
        </div>
    );
}
