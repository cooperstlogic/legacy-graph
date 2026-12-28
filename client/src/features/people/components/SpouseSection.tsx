import { Heart, HeartCrack } from 'lucide-react';
import { PersonChip } from '@/shared/components/PersonChip';
import { relationshipKeys } from './RelationshipSection';
import { marriageLabel, type SpouseSummary } from '../marriage';

/** The spouses on a person's page, each with how the marriage stands (SPECIFICATION.md §6.5.2). */
export function SpouseSection({ spouses }: { spouses: SpouseSummary[] }) {
    if (spouses.length === 0) return null;
    const keys = relationshipKeys(spouses.map(s => s.id));
    return (
        <div>
            <h3 className="text-xs font-semibold text-muted-foreground uppercase tracking-wider mb-1.5">Spouses</h3>
            <div className="space-y-1">
                {spouses.map((spouse, index) => {
                    const Icon = spouse.status === 'divorced' ? HeartCrack : Heart;
                    return (
                        <div key={keys[index]} data-testid="spouse">
                            <PersonChip id={spouse.id} />
                            <p className="flex items-center gap-1 pl-10 text-xs text-muted-foreground">
                                <Icon className="h-3 w-3 shrink-0" aria-hidden="true" />
                                {marriageLabel(spouse)}
                            </p>
                        </div>
                    );
                })}
            </div>
        </div>
    );
}
