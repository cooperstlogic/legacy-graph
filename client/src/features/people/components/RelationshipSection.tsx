import { PersonChip } from '@/shared/components/PersonChip';

/** React keys for the chips: ids repeat when two relatives are private (`N_private`). */
export function relationshipKeys(ids: readonly string[]): string[] {
    return ids.map((id, index) => `${index}:${id}`);
}

export function RelationshipSection({ title, ids }: { title: string; ids?: string[] }) {
    if (!ids || ids.length === 0) return null;
    const keys = relationshipKeys(ids);
    return (
        <div>
            <h3 className="text-xs font-semibold text-muted-foreground uppercase tracking-wider mb-1.5">{title}</h3>
            <div className="space-y-1">
                {ids.map((id, index) => (
                    <PersonChip key={keys[index]} id={id} />
                ))}
            </div>
        </div>
    );
}
