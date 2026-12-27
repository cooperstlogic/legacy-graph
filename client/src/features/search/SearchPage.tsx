import { useSearch as useRouterSearch, useNavigate } from '@tanstack/react-router';
import { useSearch } from '@/shared/api/hooks';
import { CustomAvatar } from '@/shared/components/CustomAvatar';
import { Skeleton } from '@/shared/ui/skeleton';
import { Badge } from '@/shared/ui/badge';
import { Button } from '@/shared/ui/button';
import { SearchBar } from '@/shared/components/SearchBar';
import { PageShell } from '@/shared/components/layout/PageShell';
import { useState } from 'react';
import { Users, BookOpen, MapPin } from 'lucide-react';

export function SearchPage() {
    const routerSearch = useRouterSearch({ from: '/search' }) as Record<string, string>;
    const initialQuery = routerSearch?.q ?? '';
    const [query, setQuery] = useState(initialQuery);
    const navigate = useNavigate();
    // In the address too, which coming back (or a reload) reads
    const changeQuery = (q: string) => {
        setQuery(q);
        void navigate({ to: '/search', search: q ? { q } : {}, replace: true });
    };

    const { data, isLoading } = useSearch(query || initialQuery, { limit: 50 });

    const people = data?.people ?? [];
    const stories = data?.stories ?? [];
    const places = data?.places ?? [];
    const hasResults = people.length > 0 || stories.length > 0 || places.length > 0;

    return (
        <PageShell
            maxWidth="reading"
            title="Search"
            search={
                <SearchBar
                    value={query}
                    onChange={changeQuery}
                    placeholder="Search people, stories, places…"
                />
            }
        >
            <div className="p-6 space-y-6">
                {isLoading && (
                    <div className="space-y-3">
                        {Array.from({ length: 5 }).map((_, i) => (
                            <Skeleton key={i} className="h-16 w-full rounded-lg" />
                        ))}
                    </div>
                )}

                {!isLoading && !hasResults && (query || initialQuery) && (
                    <div className="p-8 text-center text-muted-foreground">
                        No results found for "{query || initialQuery}"
                    </div>
                )}

                {people.length > 0 && (
                    <div className="space-y-3">
                        <h2 className="text-lg font-semibold flex items-center gap-2">
                            <Users className="h-5 w-5" /> People ({people.length})
                        </h2>
                        <div className="space-y-2">
                            {people.map((person) => {
                                const n = person.names?.[0];
                                const firstName = n?.first ?? n?.given ?? '';
                                const lastName = n?.last ?? n?.surname ?? '';
                                const displayName = [firstName, lastName].filter(Boolean).join(' ') || person.id;
                                return (
                                    <Button
                                        key={person.id}
                                        variant="ghost"
                                        className="w-full justify-start h-auto p-3 gap-3"
                                        onClick={() => navigate({ to: '/people/$id', params: { id: person.id } })}
                                    >
                                        <CustomAvatar
                                            firstName={firstName}
                                            lastName={lastName}
                                            className="h-10 w-10"
                                            sex={person.sex}
                                        />
                                        <div className="text-left min-w-0">
                                            <div className="font-medium">{displayName}</div>
                                            {!!person.birthDate && (
                                                <div className="text-xs text-muted-foreground truncate">{person.birthDate}</div>
                                            )}
                                        </div>
                                    </Button>
                                );
                            })}
                        </div>
                    </div>
                )}

                {stories.length > 0 && (
                    <div className="space-y-3">
                        <h2 className="text-lg font-semibold flex items-center gap-2">
                            <BookOpen className="h-5 w-5" /> Stories ({stories.length})
                        </h2>
                        <div className="space-y-2">
                            {stories.map((story) => (
                                <div
                                    key={story.id}
                                    className="p-3 rounded-lg border border-border hover:bg-muted/30 transition-colors cursor-pointer"
                                    onClick={() => navigate({ to: '/stories/$id', params: { id: story.id } })}
                                >
                                    <div className="font-medium text-sm">{story.title}</div>
                                    {!!story.excerpt && <div className="text-xs text-muted-foreground mt-1">{story.excerpt}</div>}
                                </div>
                            ))}
                        </div>
                    </div>
                )}

                {places.length > 0 && (
                    <div className="space-y-3">
                        <h2 className="text-lg font-semibold flex items-center gap-2">
                            <MapPin className="h-5 w-5" /> Places ({places.length})
                        </h2>
                        <div className="flex flex-wrap gap-2">
                            {places.map((place, idx) => (
                                <Badge key={idx} variant="secondary" className="text-sm py-1.5 px-3">
                                    {place.location}
                                </Badge>
                            ))}
                        </div>
                    </div>
                )}
            </div>
        </PageShell>
    );
}
