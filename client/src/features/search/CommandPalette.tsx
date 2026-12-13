import { useEffect, useState, useCallback, useRef } from 'react';
import { useLocation, useNavigate } from '@tanstack/react-router';
import { useUIStore } from '@/shared/store/uiStore';
import { useSearch } from '@/shared/api/hooks';
import type { PlaceResult } from '@/shared/api/hooks';
import type { SlimPersonSummary } from '@/shared/api/people';
import type { StoryFeedItem } from '@/shared/api/stories';
import { CustomAvatar } from '@/shared/components/CustomAvatar';
import {
    CommandDialog,
    CommandInput,
    CommandList,
    CommandEmpty,
    CommandGroup,
    CommandItem,
    CommandSeparator,
} from '@/shared/ui/command';
import {
    Users, BookOpen, MapPin, ArrowRight, Globe, Download, UserPlus, Upload, SunMoon, Camera, RefreshCw, Images,
    type LucideIcon,
} from 'lucide-react';
import { useFocalStore } from '@/shared/store/focalStore';
import { usePermissions } from '@/shared/api/auth';
import { useGedcomExport } from '@/shared/lib/useGedcomExport';
import { useRebuilding } from '@/shared/lib/useForceRebuild';
import { ForceRebuildDialog } from '@/shared/components/ForceRebuildDialog';
import { CreatePersonDialog } from '@/features/people/components/CreatePersonDialog';
import { NewSnapshotDialog } from '@/features/settings/SnapshotsPanel';
import { actionsReady, paletteCommands, type PaletteCommandId } from './paletteCommands';

const COMMAND_ICONS: Record<PaletteCommandId, LucideIcon> = {
    'create-person': UserPlus,
    'import-gedcom': Upload,
    'export-gedcom': Download,
    'switch-theme': SunMoon,
    'create-snapshot': Camera,
    'force-rebuild': RefreshCw,
    'view-map': Globe,
    'focal-on-map': Globe,
    'view-assets': Images,
};

function useDebounce<T>(value: T, delay: number): T {
    const [debouncedValue, setDebouncedValue] = useState(value);
    useEffect(() => {
        const timer = setTimeout(() => setDebouncedValue(value), delay);
        return () => clearTimeout(timer);
    }, [value, delay]);
    return debouncedValue;
}

export function CommandPalette() {
    const { searchOpen, setSearchOpen, toggleTheme } = useUIStore();
    const [query, setQuery] = useState('');
    const debouncedQuery = useDebounce(query, 300);
    const navigate = useNavigate();
    const focalPersonId = useFocalStore((s) => s.focalPersonId);
    const permissions = usePermissions();
    const { exportGedcom } = useGedcomExport();
    const rebuilding = useRebuilding();
    const location = useLocation();
    const [createPersonOpen, setCreatePersonOpen] = useState(false);
    const [snapshotOpen, setSnapshotOpen] = useState(false);
    const [rebuildOpen, setRebuildOpen] = useState(false);
    // A dialog a command opens waits until the palette has finished closing: opened during
    // the palette's exit, the two Radix dialogs contend (an Escape right away was lost).
    const afterClose = useRef<(() => void) | null>(null);

    // Reopening the palette drops a dialog still queued from the last close: when the palette
    // reopens during its exit, onCloseAutoFocus does not run for that close, and the queued
    // dialog would otherwise open after some later one. The store, not a render, is watched:
    // a close and reopen in one task are batched into a render that never shows it closed.
    useEffect(() => useUIStore.subscribe((state, prev) => {
        if (state.searchOpen && !prev.searchOpen) afterClose.current = null;
    }), []);

    const { data, isLoading } = useSearch(debouncedQuery, { limit: 20 });

    // Global hotkey: "/" — only when not in a text input/textarea/contenteditable
    useEffect(() => {
        const handler = (e: KeyboardEvent) => {
            if (e.key !== '/') return;
            const target = e.target as HTMLElement;
            if (
                target.tagName === 'INPUT' ||
                target.tagName === 'TEXTAREA' ||
                target.isContentEditable ||
                !!target.closest('[contenteditable="true"]')
            ) return;
            e.preventDefault();
            setSearchOpen(true);
        };
        document.addEventListener('keydown', handler);
        return () => document.removeEventListener('keydown', handler);
    }, [setSearchOpen]);

    const handleSelect = useCallback(
        (id: string) => {
            setSearchOpen(false);
            setQuery('');
            navigate({ to: '/people/$id', params: { id } });
        },
        [navigate, setSearchOpen]
    );

    const handleViewAll = useCallback(() => {
        if (!debouncedQuery) return;
        setSearchOpen(false);
        const q = debouncedQuery;
        setQuery('');
        navigate({ to: '/search', search: { q } });
    }, [debouncedQuery, navigate, setSearchOpen]);

    const runCommand = useCallback((id: PaletteCommandId) => {
        setSearchOpen(false);
        setQuery('');
        switch (id) {
            case 'create-person': afterClose.current = () => setCreatePersonOpen(true); break;
            case 'import-gedcom':
                if (location.pathname === '/settings' && location.hash === 'data') {
                    // Same URL: the router does not navigate, so scroll back to Data ourselves
                    afterClose.current = () => document.getElementById('data')?.scrollIntoView({ block: 'start' });
                } else {
                    navigate({ to: '/settings', hash: 'data' });
                }
                break;
            case 'export-gedcom': void exportGedcom(); break;
            case 'switch-theme': toggleTheme(); break;
            case 'create-snapshot': afterClose.current = () => setSnapshotOpen(true); break;
            case 'force-rebuild':
                // Ignored while a rebuild is running
                if (!rebuilding) afterClose.current = () => setRebuildOpen(true);
                break;
            case 'view-map': navigate({ to: '/map' }); break;
            case 'focal-on-map':
                if (focalPersonId) navigate({ to: '/map', search: { scope: 'lineage', person: focalPersonId } });
                break;
            case 'view-assets': navigate({ to: '/assets' }); break;
        }
    }, [setSearchOpen, navigate, exportGedcom, toggleTheme, rebuilding, focalPersonId, location.pathname, location.hash]);

    // Filtered by role and by the query; for a typed query only once the search has caught up
    // with it, so they appear with the results and an early Enter runs nothing (SPECIFICATION.md §6.4)
    const commands = actionsReady({ query, debouncedQuery, searching: isLoading })
        ? paletteCommands(permissions, { hasFocalPerson: !!focalPersonId }, query)
        : [];
    const actions = commands.length > 0 && (
        <CommandGroup heading="Actions">
            {commands.map((command) => {
                const Icon = COMMAND_ICONS[command.id];
                return (
                    <CommandItem
                        key={command.id}
                        value={`action-${command.id}`}
                        onSelect={() => runCommand(command.id)}
                        className="flex items-center gap-3 py-2"
                    >
                        <Icon className="h-5 w-5 text-muted-foreground shrink-0" />
                        <span>{command.label}</span>
                    </CommandItem>
                );
            })}
        </CommandGroup>
    );

    // Extract result categories from the search response { people, stories, places }
    const people: SlimPersonSummary[] = data?.people ?? [];
    const stories: StoryFeedItem[] = data?.stories ?? [];
    const places: PlaceResult[] = data?.places ?? [];

    return (
        <>
            <CommandDialog
                open={searchOpen}
                onOpenChange={(open) => {
                    setSearchOpen(open);
                    if (!open) setQuery('');
                }}
                title="Search"
                description="Search for people, stories, and places"
                showCloseButton={false}
                shouldFilter={false}
                onCloseAutoFocus={(event) => {
                    const open = afterClose.current;
                    if (!open) return;
                    afterClose.current = null;
                    event.preventDefault();   // the next dialog takes focus
                    open();
                }}
            >
                <CommandInput
                    placeholder="Search people, stories, places..."
                    value={query}
                    onValueChange={setQuery}
                />
                <CommandList>
                    {!query && actions}
                    {/* cmdk shows Empty only when the list has no item at all, actions included */}
                    {debouncedQuery && !isLoading && people.length === 0 && stories.length === 0 && places.length === 0 && (
                        <CommandEmpty>No results found for "{debouncedQuery}"</CommandEmpty>
                    )}
                    {isLoading && debouncedQuery && (
                        <div className="py-6 text-center text-sm text-muted-foreground">Searching...</div>
                    )}

                    {people.length > 0 && (
                        <CommandGroup heading="People">
                            {people.map((person) => {
                                const n = person.names?.[0];
                                const firstName = n?.first ?? n?.given ?? '';
                                const lastName = n?.last ?? n?.surname ?? '';
                                const displayName = `${firstName} ${lastName}`.trim() || 'Unknown';
                                return (
                                    <CommandItem
                                        key={person.id}
                                        value={`person-${person.id}-${displayName}`}
                                        onSelect={() => handleSelect(person.id)}
                                        className="flex items-center gap-3 py-2"
                                    >
                                        <CustomAvatar
                                            firstName={firstName}
                                            lastName={lastName}
                                            className="h-8 w-8"
                                            sex={person.sex}
                                        />
                                        <div className="flex flex-col min-w-0">
                                            <span className="font-medium truncate">{displayName}</span>
                                            {!!person.birthDate && (
                                                <span className="text-xs text-muted-foreground truncate">b. {person.birthDate}</span>
                                            )}
                                        </div>
                                        <Users className="ml-auto h-4 w-4 text-muted-foreground shrink-0" />
                                    </CommandItem>
                                );
                            })}
                        </CommandGroup>
                    )}

                    {stories.length > 0 && (
                        <>
                            <CommandSeparator />
                            <CommandGroup heading="Stories">
                                {stories.map((story) => (
                                    <CommandItem
                                        key={story.id}
                                        value={`story-${story.id}`}
                                        onSelect={handleViewAll}
                                        className="flex items-center gap-3 py-2"
                                    >
                                        <BookOpen className="h-5 w-5 text-muted-foreground shrink-0" />
                                        <div className="flex flex-col min-w-0">
                                            <span className="font-medium truncate">{story.title}</span>
                                            {!!story.excerpt && (
                                                <span className="text-xs text-muted-foreground truncate">{story.excerpt}</span>
                                            )}
                                        </div>
                                    </CommandItem>
                                ))}
                            </CommandGroup>
                        </>
                    )}

                    {places.length > 0 && (
                        <>
                            <CommandSeparator />
                            <CommandGroup heading="Places">
                                {places.map((place, idx) => (
                                    <CommandItem
                                        key={`place-${idx}`}
                                        value={`place-${place.location}`}
                                        className="flex items-center gap-3 py-2"
                                    >
                                        <MapPin className="h-5 w-5 text-muted-foreground shrink-0" />
                                        <span className="font-medium truncate">{place.location}</span>
                                    </CommandItem>
                                ))}
                            </CommandGroup>
                        </>
                    )}

                    {query && actions && (
                        <>
                            {(people.length > 0 || stories.length > 0 || places.length > 0) && <CommandSeparator />}
                            {actions}
                        </>
                    )}

                    {debouncedQuery && !isLoading && (people.length > 0 || stories.length > 0 || places.length > 0) && (
                        <>
                            <CommandSeparator />
                            <CommandGroup>
                                <CommandItem
                                    onSelect={handleViewAll}
                                    className="flex items-center justify-center gap-2 py-2 text-muted-foreground"
                                >
                                    <ArrowRight className="h-4 w-4" />
                                    <span>View all results for "{debouncedQuery}"</span>
                                </CommandItem>
                            </CommandGroup>
                        </>
                    )}
                </CommandList>
            </CommandDialog>
            {/* Mounted only for the roles that may run the command */}
            {permissions.canEdit && (
                <CreatePersonDialog
                    isOpen={createPersonOpen}
                    onClose={() => setCreatePersonOpen(false)}
                    onCreated={(id) => navigate({ to: '/people/$id', params: { id } })}
                />
            )}
            {permissions.isAdmin && <ForceRebuildDialog open={rebuildOpen} onOpenChange={setRebuildOpen} />}
            {/* Mounted only while open, so each opening starts empty */}
            {snapshotOpen && <NewSnapshotDialog onClose={() => setSnapshotOpen(false)} />}
        </>
    );
}
