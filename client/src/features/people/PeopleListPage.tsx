import { useState, useCallback, useRef, useEffect, useLayoutEffect, type MouseEvent } from 'react';
import { Link, useNavigate } from '@tanstack/react-router';
import { useKeptState } from '@/shared/lib/keptState';
import { usePeople, useSearch } from '@/shared/api/hooks';
import type { SlimPersonSummary } from '@/shared/api/people';
import { CustomAvatar } from '@/shared/components/CustomAvatar';
import { loadAvatarCrop } from '@/shared/lib/avatarCrop';
import { CreatePersonDialog } from '@/features/people/components/CreatePersonDialog';
import { usePermissions } from '@/shared/api/auth';
import { PageColumn, PageShell } from '@/shared/components/layout/PageShell';
import { SearchBar } from '@/shared/components/SearchBar';
import { Badge } from '@/shared/ui/badge';
import { Skeleton } from '@/shared/ui/skeleton';
import { Button } from '@/shared/ui/button';
import { cn } from '@/shared/lib/cn';
import { useBreakpoint } from '@/shared/lib/breakpoint';
import { useVirtualRows } from '@/shared/lib/virtualRows';
import {
    TABLE_GRID, chipSorts, columnSorts, firstOrder, lifespan, type SortField, type SortOrder,
} from '@/features/people/peopleList';
import { ArrowDown, ArrowUp, ArrowUpDown, UserPlus } from 'lucide-react';

const PAGE_SIZE = 50;

/** The table's sticky heading (px): rows scroll under it. */
const HEADING_HEIGHT = 36;
/** The same with a finger's taller buttons, and the line below them. */
const TOUCH_HEADING_HEIGHT = 45;
/** A phone's card and a table row, before they are measured (px). */
const CARD_HEIGHT = 56;
const ROW_HEIGHT = 48;
/** Above and below a row's content (px): its py-2. */
const ROW_PADDING = 8;

function SortIcon({ active, order }: { active: boolean; order: SortOrder }) {
    const Icon = !active ? ArrowUpDown : order === 'asc' ? ArrowUp : ArrowDown;
    return <Icon className={cn('h-3 w-3 shrink-0', !active && 'opacity-40')} />;
}

function TagList({ tags }: { tags: string[] }) {
    return (
        // One line, so every row is as tall as the next: the badges shrink to share it
        <div className="flex min-w-0 gap-1" title={tags.join(', ') || undefined}>
            {tags.slice(0, 3).map((tag) => (
                <Badge key={tag} variant="secondary" className="min-w-0 shrink text-[10px] px-1.5 py-0">
                    <span className="truncate">{tag}</span>
                </Badge>
            ))}
            {tags.length > 3 && (
                <Badge variant="outline" className="text-[10px] px-1.5 py-0">
                    +{tags.length - 3}
                </Badge>
            )}
        </div>
    );
}

function NameLink({ id, name, onFocusChange }: { id: string; name: string; onFocusChange: (focusedId: string | null) => void }) {
    return (
        <Link
            to="/people/$id"
            params={{ id }}
            title={name}
            onFocus={() => onFocusChange(id)}
            onBlur={() => onFocusChange(null)}
            // Its row takes the tap, so it needn't be tall itself
            className="block truncate rounded text-sm font-medium pointer-coarse:min-h-0 pointer-coarse:min-w-0 outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
            {name}
        </Link>
    );
}

/** The rows' placeholders while the people load. */
function LoadingRows({ grid }: { grid: string | null }) {
    return Array.from({ length: 10 }).map((_, i) => grid ? (
        <div key={i} className={cn(grid, 'py-2')}>
            <Skeleton className="h-8 w-8 rounded-full" />
            <Skeleton className="h-4 w-48 max-w-full" />
            <Skeleton className="h-4 w-16 max-w-full" />
            <Skeleton className="h-4 w-16 max-w-full" />
            {grid === TABLE_GRID.desktop && <>
                <Skeleton className="h-4 w-24 max-w-full" />
                <Skeleton className="ml-auto h-4 w-8 max-w-full" />
            </>}
        </div>
    ) : (
        <div key={i} className="flex items-center gap-3 px-3 py-2">
            <Skeleton className="h-10 w-10 shrink-0 rounded-full" />
            <div className="min-w-0 flex-1 space-y-2">
                <Skeleton className="h-4 w-48 max-w-full" />
                <Skeleton className="h-3 w-32 max-w-full" />
            </div>
        </div>
    ));
}

export function PeopleListPage() {
    const [offset, setOffset] = useKeptState('people.offset', 0);
    const [sort, setSort] = useKeptState<SortField>('people.sort', 'last_modified');
    const [order, setOrder] = useKeptState<SortOrder>('people.order', 'desc');
    const [filter, setFilter] = useKeptState('people.filter', '');
    const [debouncedFilter, setDebouncedFilter] = useState(filter);
    const [createOpen, setCreateOpen] = useState(false);
    const { canEdit } = usePermissions();
    const breakpoint = useBreakpoint();
    const grid = breakpoint === 'mobile' ? null : TABLE_GRID[breakpoint];
    const navigate = useNavigate();

    // Debounce the filter input (300ms)
    useEffect(() => {
        // Not on the first render: it would put back a page turned right after loading
        if (filter === debouncedFilter) return;
        const timer = setTimeout(() => {
            setDebouncedFilter(filter);
            setOffset(0);
        }, 300);
        return () => clearTimeout(timer);
    }, [filter, debouncedFilter, setOffset]);

    const isSearchMode = !!debouncedFilter;

    const { data: peopleData, isLoading: peopleLoading, isError: peopleError } = usePeople(
        isSearchMode ? undefined : { limit: PAGE_SIZE, offset, sort, order }
    );
    const { data: searchData, isLoading: searchLoading, isError: searchError } = useSearch(
        debouncedFilter,
        { limit: PAGE_SIZE, offset: 0 }
    );

    const parentRef = useRef<HTMLDivElement>(null);

    const isLoading = isSearchMode ? searchLoading : peopleLoading;
    // A failed refresh leaves the people it already has
    const isError = isSearchMode ? searchError && !searchData : peopleError && !peopleData;

    const people: SlimPersonSummary[] = isSearchMode
        ? (searchData?.people ?? [])
        : (peopleData?.people ?? []);

    const searchTotalCount: number = isSearchMode
        ? (searchData?.totalCounts?.people ?? 0)
        : 0;

    const totalCount = isSearchMode ? searchTotalCount : (peopleData?.totalCount ?? 0);

    // Fewer people than when this page was left (a restore, an import): the last page there is
    if (!isSearchMode && peopleData && offset > 0 && offset >= totalCount) {
        setOffset(Math.max(0, Math.ceil(totalCount / PAGE_SIZE) - 1) * PAGE_SIZE);
    }

    const [headingHeight] = useState(() => window.matchMedia('(pointer: coarse)').matches ? TOUCH_HEADING_HEIGHT : HEADING_HEIGHT);
    const rowsOffset = grid ? headingHeight : 0;
    const rowVirtualizer = useVirtualRows({
        scrollRef: parentRef,
        listKey: JSON.stringify([debouncedFilter, offset, sort, order]),
        itemCount: people.length,
        layout: grid ? 'table' : 'cards',
        estimateHeight: grid ? ROW_HEIGHT : CARD_HEIGHT,
        before: rowsOffset,
        overscan: 10,
    });

    // Cards and table rows are different elements, so changing between them drops the focus:
    // put it back on the person who had it
    const focusedPerson = useRef<string | null>(null);
    const setFocusedPerson = useCallback((id: string | null) => { focusedPerson.current = id; }, []);
    const hasTable = grid !== null;
    useLayoutEffect(() => {
        if (!focusedPerson.current || document.activeElement !== document.body) return;
        parentRef.current
            ?.querySelector<HTMLElement>(`a[href="/people/${CSS.escape(focusedPerson.current)}"]`)
            ?.focus({ preventScroll: true });
    }, [hasTable]);

    const toggleSort = (field: SortField) => {
        if (sort === field) {
            setOrder((prev) => (prev === 'asc' ? 'desc' : 'asc'));
        } else {
            setSort(field);
            setOrder(firstOrder(field));
        }
        setOffset(0);
    };

    /** The arrow beside the sort in use, in words, for screen readers. */
    const describeSort = (field: SortField) =>
        sort !== field ? undefined : order === 'asc' ? 'ascending' : 'descending';

    // The name is the link that opens a person; the rest of the row is a bigger target for a pointer
    const handleRowClick = useCallback((event: MouseEvent, id: string) => {
        if ((event.target as Element).closest('a')) return;
        navigate({ to: '/people/$id', params: { id } });
    }, [navigate]);

    const totalPages = Math.ceil(totalCount / PAGE_SIZE);
    const currentPage = Math.floor(offset / PAGE_SIZE) + 1;

    return (
        <PageShell
            title="People"
            search={
                <SearchBar
                    value={filter}
                    onChange={setFilter}
                    placeholder="Search all people…"
                />
            }
            toolbar={
                <>
                    {/* Search results are ranked, so there is nothing to sort */}
                    {!isSearchMode && (
                        <div className="flex items-center gap-1 shrink-0">
                            {chipSorts(breakpoint).map(({ key, label }) => (
                                <button
                                    key={key}
                                    type="button"
                                    aria-pressed={sort === key}
                                    aria-description={describeSort(key)}
                                    onClick={() => toggleSort(key)}
                                    className={cn(
                                        'px-2.5 py-1 rounded-md text-xs font-medium transition-colors flex items-center gap-1',
                                        sort === key
                                            ? 'bg-primary text-primary-foreground'
                                            : 'bg-muted text-muted-foreground hover:bg-muted/80',
                                    )}
                                >
                                    {label}
                                    <SortIcon active={sort === key} order={order} />
                                </button>
                            ))}
                        </div>
                    )}
                    <span className="ml-auto text-xs text-muted-foreground shrink-0">
                        {isSearchMode
                            ? `${totalCount} result${totalCount === 1 ? '' : 's'}`
                            : `${totalCount} ${totalCount === 1 ? 'person' : 'people'}`}
                    </span>
                </>
            }
            primaryAction={canEdit ? { label: 'New Person', icon: UserPlus, onClick: () => setCreateOpen(true) } : undefined}
            maxWidth="content"
            ownScroller
            bodyClassName="flex flex-col overflow-clip"
            overlays={
                <CreatePersonDialog
                    isOpen={createOpen}
                    onClose={() => setCreateOpen(false)}
                    onCreated={(id) => navigate({ to: '/people/$id', params: { id } })}
                />
            }
        >
            <div
                ref={parentRef}
                // Focusing a name scrolls it out from under the sticky heading
                style={{ scrollPaddingTop: rowsOffset + ROW_PADDING, scrollPaddingBottom: ROW_PADDING }}
                className="min-h-0 flex-1 overflow-auto px-4 xl:px-6 [scrollbar-gutter:stable]"
            >
                <PageColumn>
                {grid && (
                    // Inside the scroller, so its columns line up with the rows' beside a scrollbar too
                    <div
                        style={{ height: headingHeight }}
                        className={cn(grid, 'sticky top-0 z-10 border-b border-border bg-background text-xs font-medium text-muted-foreground uppercase tracking-wider')}
                    >
                        <div />
                        {columnSorts(breakpoint).map(({ key, label }) => {
                            const end = key === 'assetCount' && 'justify-end';
                            return isSearchMode ? (
                                <div key={key} className={cn('flex min-w-0', end)}>{label}</div>
                            ) : (
                                <button
                                    key={key}
                                    type="button"
                                    aria-pressed={sort === key}
                                    aria-description={describeSort(key)}
                                    onClick={() => toggleSort(key)}
                                    className={cn('flex min-w-0 items-center gap-1 uppercase tracking-wider transition-colors hover:text-foreground', sort === key && 'text-foreground', end)}
                                >
                                    {label}
                                    <SortIcon active={sort === key} order={order} />
                                </button>
                            );
                        })}
                    </div>
                )}
                {isLoading ? (
                    <LoadingRows grid={grid} />
                ) : isError ? (
                    <div className="p-8 text-center text-muted-foreground">
                        Failed to load people. Is the backend running?
                    </div>
                ) : people.length === 0 ? (
                    <div className="p-8 text-center text-muted-foreground">
                        {isSearchMode ? `No people matching "${debouncedFilter}"` : 'No people found in the graph'}
                    </div>
                ) : (
                    <div style={{ height: `${rowVirtualizer.getTotalSize()}px`, width: '100%', position: 'relative' }}>
                        {rowVirtualizer.getVirtualItems().map((virtualRow) => {
                            const person: SlimPersonSummary = people[virtualRow.index];
                            const primaryName = person.names?.[0];
                            const firstName = primaryName?.first || primaryName?.given || '';
                            const lastName = primaryName?.last || primaryName?.surname || '';
                            const displayName = `${firstName} ${lastName}`.trim() || 'Unknown';

                            return (
                                <div
                                    // By layout, to be measured again in another, and by person
                                    key={`${virtualRow.key}:${person.id}`}
                                    data-index={virtualRow.index}
                                    // The whole row opens the person
                                    data-tap-area
                                    ref={rowVirtualizer.measureElement}
                                    style={{
                                        position: 'absolute',
                                        top: 0,
                                        left: 0,
                                        width: '100%',
                                        transform: `translateY(${virtualRow.start - rowsOffset}px)`,
                                    }}
                                    className={cn(
                                        grid ?? 'flex items-center gap-3 px-3',
                                        'cursor-pointer rounded py-2 transition-colors hover:bg-muted/50',
                                    )}
                                    onClick={(e) => handleRowClick(e, person.id)}
                                >
                                    <CustomAvatar
                                        firstName={firstName}
                                        lastName={lastName}
                                        photoFilename={person.primaryAsset}
                                        className={grid ? 'h-8 w-8' : 'h-10 w-10'}
                                        cropData={loadAvatarCrop(person.id)}
                                        sex={person.sex}
                                    />
                                    {grid ? <>
                                        <NameLink id={person.id} name={displayName} onFocusChange={setFocusedPerson} />
                                        <span className="text-sm text-muted-foreground font-mono truncate" title={person.birthDate}>
                                            {person.birthDate || '—'}
                                        </span>
                                        <span className="text-sm text-muted-foreground font-mono truncate" title={person.deathDate}>
                                            {person.deathDate || '—'}
                                        </span>
                                        {breakpoint === 'desktop' && <>
                                            <TagList tags={person.tags ?? []} />
                                            <span className="text-sm text-muted-foreground text-right font-mono truncate">
                                                {person.assetCount ?? 0}
                                            </span>
                                        </>}
                                    </> : (
                                        <div className="min-w-0 flex-1">
                                            <NameLink id={person.id} name={displayName} onFocusChange={setFocusedPerson} />
                                            <p className="truncate text-xs text-muted-foreground">
                                                {lifespan(person.birthDate, person.deathDate)}
                                            </p>
                                        </div>
                                    )}
                                </div>
                            );
                        })}
                    </div>
                )}
                </PageColumn>
            </div>

            {!isSearchMode && totalPages > 1 && (
                <div className="px-4 xl:px-6 py-3 border-t border-border">
                <PageColumn className="flex items-center justify-between">
                    <span className="text-sm text-muted-foreground">
                        Page {currentPage} of {totalPages}
                    </span>
                    <div className="flex gap-2">
                        <Button variant="outline" size="sm" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - PAGE_SIZE))}>
                            Previous
                        </Button>
                        <Button variant="outline" size="sm" disabled={offset + PAGE_SIZE >= totalCount} onClick={() => setOffset(offset + PAGE_SIZE)}>
                            Next
                        </Button>
                    </div>
                </PageColumn>
                </div>
            )}
        </PageShell>
    );
}
