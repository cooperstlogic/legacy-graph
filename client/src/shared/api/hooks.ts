import { useQuery, useMutation, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { systemStatusPollMs } from '@/shared/lib/navStatus';
import { isPrivatePlaceholder } from '@/shared/lib/privacy';
import { ApiError } from './errors';
import { peopleApi } from './people';
import type { CreatePersonInput, PersonDetail, SlimPersonSummary } from './people';
import {
    apiFetch, deleteAsset, deleteAssetPermanently, searchPlaces, resolvePlace,
    getAssets, updateAssetMeta, deleteGalleryAsset, uploadEventMedia, linkAssetToPerson,
    unlinkAssetFromPerson, uploadGalleryAssets,
} from './client';
import type { AssetListResponse, AssetListItem, AssetsQueryParams, UploadGalleryAssetsResult } from './client';
import type { Place } from './people';
import { storiesApi } from './stories';
import type { CreateStoryInput, UpdateStoryInput, StoryFeedItem, FullStory } from './stories';
import { cacheConflictCurrent, onWrite, versionedFetch, type BaseVersion } from './versions';
import { gitApi, type RestoreRequest } from './git';
import { gitStatusPollMs } from '@/shared/lib/gitFormat';

// ── Versions (§5.5) ────────────────────────────────────────────────────────

/** The cached person's version (any timeline page), the base for short-lived editors. */
export function cachedPersonVersion(queryClient: QueryClient, id: string): string | undefined {
    for (const [, data] of queryClient.getQueriesData<PersonDetail>({ queryKey: ['person', id] })) {
        if (data?._version) return data._version;
    }
    return undefined;
}

export function cachedStoryVersion(queryClient: QueryClient, id: string): string | undefined {
    return queryClient.getQueryData<FullStory>(['story', id])?._version;
}

/**
 * Keep cached `_version`s in step with this tab's own writes (uploads, unlinks, saves), so
 * the next save from cached data isn't checked against a version we replaced ourselves.
 * Call once with the app's QueryClient; returns an unsubscribe function.
 */
export function syncCachedVersions(queryClient: QueryClient): () => void {
    return onWrite(({ kind, id, previous, version }) => {
        queryClient.setQueriesData<{ _version?: string }>({ queryKey: [kind, id] }, (old) =>
            old && old._version === previous ? { ...old, _version: version } : old);
    });
}

export interface PlaceResult {
    location: string;
    count: number;
}

export interface SearchResponse {
    people: SlimPersonSummary[];
    stories: StoryFeedItem[];
    places: PlaceResult[];
    totalCounts: {
        people: number;
        stories: number;
        places: number;
    };
}

export interface SystemStatus {
    nodeCount: number;
    edgeCount: number;
    hydrationState: string;
    cacheAge: number | null;
    heapUsedMB?: number;
    heapTotalMB?: number;
    heapLimitMB?: number;
    heapWarning?: boolean;
    hydrationDurationMs?: number | null;
    cacheHitRatio?: number | null;
}

export interface StatsResponse {
    totalPeople: number;
    totalFamilies: number;
    lastModified: string | null;
}

export interface GraphNodeData {
    id: string;
    label: string;
    sex: string;
    birthYear: number | null;
    deathYear: number | null;
    birthPlace: string | null;
    deathPlace: string | null;
    primaryAsset: string | null;
}

export interface GraphLinkData {
    source: string;
    target: string;
    type: 'parent_child' | 'spouse';
    status?: string;
}

export const usePeople = (params?: { limit?: number; offset?: number; sort?: string; order?: string }) => {
    return useQuery({
        queryKey: ['people', params],
        queryFn: () => peopleApi.getPeople(params)
    });
};

export const usePerson = (id: string, timelineParams?: { limit?: number; offset?: number }) => {
    return useQuery({
        queryKey: ['person', id, timelineParams],
        queryFn: () => peopleApi.getPerson(id, timelineParams),
        // The private placeholder (§6.14) names nobody: there is nothing to fetch
        enabled: !!id && !isPrivatePlaceholder(id),
        // Not found (deleted, or private to a guest) won't change on a retry
        retry: (failures, error) => !(error instanceof ApiError && error.status === 404) && failures < 3,
    });
};

export const useSearch = (q: string, params?: { limit?: number; offset?: number }) => {
    return useQuery({
        queryKey: ['search', q, params],
        queryFn: async () => {
            const searchParams = new URLSearchParams();
            if (q) searchParams.append('q', q);
            if (params?.limit !== undefined) searchParams.append('limit', String(params.limit));
            if (params?.offset !== undefined) searchParams.append('offset', String(params.offset));
            return apiFetch<SearchResponse>(`/search?${searchParams.toString()}`);
        },
        enabled: !!q
    });
};

export const useSystemStatus = () => {
    return useQuery({
        queryKey: ['systemStatus'],
        queryFn: () => apiFetch<SystemStatus>('/system/status'),
        refetchInterval: (query) => systemStatusPollMs(query.state.data),
    });
};

export const useStats = ({ enabled = true }: { enabled?: boolean } = {}) => {
    return useQuery({
        enabled,
        queryKey: ['stats'],
        queryFn: () => apiFetch<StatsResponse>('/stats')
    });
};

export const useGraphData = () => {
    return useQuery({
        queryKey: ['graphData'],
        queryFn: async () => {
            const raw = await apiFetch<{ nodes: GraphNodeData[]; edges: GraphLinkData[] }>('/graph');
            return { nodes: raw.nodes, links: raw.edges };
        },
        staleTime: 30_000
    });
};

/** Someone was added or changed: the charts and the map are drawn from people too. */
function peopleChanged(queryClient: QueryClient) {
    for (const key of ['people', 'search', 'graphData', 'map/events']) queryClient.invalidateQueries({ queryKey: [key] });
}

/** Refetch the partners a save changed too (a marriage or divorce is in both files, §5.5). */
function partnersChanged(queryClient: QueryClient, ids: string[] | undefined) {
    for (const id of ids ?? []) queryClient.invalidateQueries({ queryKey: ['person', id] });
}

export const useCreatePerson = () => {
    const queryClient = useQueryClient();

    return useMutation({
        mutationFn: (data: CreatePersonInput) => peopleApi.createPerson(data),
        onSuccess: () => peopleChanged(queryClient),
    });
};

export const useDeleteAsset = () => {
    const queryClient = useQueryClient();
    return useMutation({
        mutationFn: ({ personId, filename }: { personId: string; filename: string }) =>
            deleteAsset(personId, filename),
        onMutate: async ({ personId, filename }) => {
            await queryClient.cancelQueries({ queryKey: ['person', personId] });
            const previousData = queryClient.getQueriesData({ queryKey: ['person', personId] });
            queryClient.setQueriesData(
                { queryKey: ['person', personId] },
                (old: PersonDetail | undefined) => {
                    if (!old) return old;
                    return { ...old, assets: old.assets.filter((a) => a !== filename) };
                }
            );
            return { previousData };
        },
        onError: (_err, { personId }, context) => {
            if (context?.previousData) {
                for (const [queryKey, data] of context.previousData) {
                    queryClient.setQueryData(queryKey, data);
                }
            }
            queryClient.invalidateQueries({ queryKey: ['person', personId] });
        },
        onSuccess: (_data, { personId }) => {
            queryClient.invalidateQueries({ queryKey: ['person', personId] });
            queryClient.invalidateQueries({ queryKey: ['people'] });
        },
    });
};

export const useDeleteAssetPermanently = () => {
    const queryClient = useQueryClient();
    return useMutation({
        mutationFn: ({ personId, filename }: { personId: string; filename: string }) =>
            deleteAssetPermanently(personId, filename),
        onMutate: async ({ personId, filename }) => {
            await queryClient.cancelQueries({ queryKey: ['person', personId] });
            const previousData = queryClient.getQueriesData({ queryKey: ['person', personId] });
            queryClient.setQueriesData(
                { queryKey: ['person', personId] },
                (old: PersonDetail | undefined) => {
                    if (!old) return old;
                    return { ...old, assets: old.assets.filter((a) => a !== filename) };
                }
            );
            return { previousData };
        },
        onError: (_err, { personId }, context) => {
            if (context?.previousData) {
                for (const [queryKey, data] of context.previousData) {
                    queryClient.setQueryData(queryKey, data);
                }
            }
            queryClient.invalidateQueries({ queryKey: ['person', personId] });
        },
        onSuccess: (_data, { personId }) => {
            queryClient.invalidateQueries({ queryKey: ['person', personId] });
            queryClient.invalidateQueries({ queryKey: ['people'] });
            queryClient.invalidateQueries({ queryKey: ['assets'] });
        },
    });
};

export const usePlacesSearch = (q: string) => {
    return useQuery({
        queryKey: ['placesSearch', q],
        queryFn: () => searchPlaces(q),
        enabled: q.trim().length >= 2,
        staleTime: 60_000,
        placeholderData: (prev) => prev,
    });
};

export const useResolvePlace = () => {
    return useMutation({
        mutationFn: (name: string) => resolvePlace(name),
    });
};

// ── Stories ────────────────────────────────────────────────────────────────

export const useStories = (params?: { limit?: number; offset?: number; sort?: string; personIds?: string[]; q?: string }) => {
    return useQuery({
        queryKey: ['stories', params],
        queryFn: () => storiesApi.getStories(params),
    });
};

export const useStory = (id: string) => {
    return useQuery({
        queryKey: ['story', id],
        queryFn: () => storiesApi.getStory(id),
        enabled: !!id && id !== 'new',
    });
};

export const useCreateStory = () => {
    const queryClient = useQueryClient();
    return useMutation({
        mutationFn: ({ data, createKey }: { data: CreateStoryInput; createKey: string }) => storiesApi.createStory(data, createKey),
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: ['stories'] });
            queryClient.invalidateQueries({ queryKey: ['search'] });
        },
    });
};

export const useUpdateStory = () => {
    const queryClient = useQueryClient();
    return useMutation({
        /** `baseVersion`: the version the change was made from; defaults to the cached story's. */
        mutationFn: ({ id, data, baseVersion }: { id: string; data: UpdateStoryInput; baseVersion?: BaseVersion }) =>
            storiesApi.updateStory(id, data, baseVersion ?? (() => cachedStoryVersion(queryClient, id))),
        onSuccess: async (result, variables) => {
            // A copy asked for before this save is out of date: it must not replace the result
            await queryClient.cancelQueries({ queryKey: ['story', variables.id] });
            queryClient.setQueryData(['story', variables.id], result);
            queryClient.invalidateQueries({ queryKey: ['stories'] });
            queryClient.invalidateQueries({ queryKey: ['search'] });
        },
        // 409 CONFLICT (§5.5): show the other person's version. The Story Editor never
        // copies a refetched story over unsaved edits, so the user's text stays.
        onError: (error, variables) => {
            cacheConflictCurrent(queryClient, ['story', variables.id], error);
        },
    });
};

export const useDeleteStory = () => {
    const queryClient = useQueryClient();
    return useMutation({
        mutationFn: (id: string) => storiesApi.deleteStory(id),
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: ['stories'] });
            queryClient.invalidateQueries({ queryKey: ['search'] });
        },
    });
};

export const useDeleteStoryMedia = () => {
    const queryClient = useQueryClient();
    return useMutation({
        mutationFn: ({ id, filename, permanent = false }: { id: string; filename: string; permanent?: boolean }) =>
            storiesApi.deleteStoryMedia(id, filename, permanent),
        onSuccess: (_result, variables) => {
            queryClient.invalidateQueries({ queryKey: ['story', variables.id] });
            queryClient.invalidateQueries({ queryKey: ['stories'] });
        },
    });
};

export const useUploadStoryMedia = () => {
    const queryClient = useQueryClient();
    return useMutation({
        mutationFn: ({ id, file, signal }: { id: string; file: File; signal?: AbortSignal }) =>
            storiesApi.uploadMedia(id, file, signal),
        onSuccess: (_result, variables) => {
            queryClient.invalidateQueries({ queryKey: ['story', variables.id] });
        },
    });
};

// ── People mutations ───────────────────────────────────────────────────────

export const useUpdatePerson = () => {
    const queryClient = useQueryClient();

    return useMutation({
        /**
         * `baseVersion`: the version the change was made from (§5.5). Defaults to the cached
         * person's, read when the request starts, since dialogs build changes from the cache.
         */
        mutationFn: async ({ id, updates, baseVersion }: {
            id: string;
            updates: Record<string, unknown>;
            baseVersion?: BaseVersion;
        }) => {
            const response = await versionedFetch('person', id, `/api/people/${encodeURIComponent(id)}`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(updates)
            }, { ifMatch: baseVersion ?? (() => cachedPersonVersion(queryClient, id)) });
            return response.json() as Promise<PersonDetail>;
        },
        onSuccess: ({ _also_changed, ...data }, variables) => {
            partnersChanged(queryClient, _also_changed);
            // Show the saved data at once (keeping _computed / timeline until the refetch),
            // so a follow-up save builds on it.
            queryClient.setQueriesData<PersonDetail>({ queryKey: ['person', variables.id] }, (old) =>
                old ? { ...old, ...data, _computed: old._computed, timeline: old.timeline } : old);
        },
        onSettled: (_data, _error, variables) => {
            // Relatives' pages say things worked out from this person (a death makes the partner
            // widowed): they are fetched again when next opened
            queryClient.invalidateQueries({ queryKey: ['person'], refetchType: 'none' });
            queryClient.invalidateQueries({ queryKey: ['person', variables.id] });
            peopleChanged(queryClient);
        }
    });
};

// ── Asset Gallery ──────────────────────────────────────────────────────────

export const useAssets = (params?: AssetsQueryParams) => {
    return useQuery({
        queryKey: ['assets', params],
        queryFn: () => getAssets(params),
        staleTime: 30_000,
    });
};

export const useUpdateAssetMeta = () => {
    const queryClient = useQueryClient();
    return useMutation({
        mutationFn: ({ filename, meta }: { filename: string; meta: { name?: string; description?: string; date?: string; location?: Place } }) =>
            updateAssetMeta(filename, meta),
        onMutate: async ({ filename, meta }) => {
            await queryClient.cancelQueries({ queryKey: ['assets'] });
            const previousData = queryClient.getQueriesData<AssetListResponse>({ queryKey: ['assets'] });
            queryClient.setQueriesData<AssetListResponse>({ queryKey: ['assets'] }, (old) => {
                if (!old) return old;
                return {
                    ...old,
                    assets: old.assets.map((a: AssetListItem) =>
                        a.filename === filename
                            ? { ...a, metadata: { ...a.metadata, ...meta } }
                            : a
                    ),
                };
            });
            return { previousData };
        },
        onError: (_err, _vars, context) => {
            if (context?.previousData) {
                for (const [queryKey, data] of context.previousData) {
                    queryClient.setQueryData(queryKey, data);
                }
            }
        },
        onSettled: () => {
            queryClient.invalidateQueries({ queryKey: ['assets'] });
        },
    });
};

export const useDeleteGalleryAsset = () => {
    const queryClient = useQueryClient();
    return useMutation({
        mutationFn: ({ filename, force }: { filename: string; force?: boolean }) =>
            deleteGalleryAsset(filename, force),
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: ['assets'] });
            // Also invalidate person queries so event.assets[] stale refs disappear immediately
            queryClient.invalidateQueries({ queryKey: ['person'] });
        },
    });
};

export const useUploadEventMedia = () => {
    const queryClient = useQueryClient();
    return useMutation({
        mutationFn: ({ personId, eventId, file }: { personId: string; eventId: string; file: File }) =>
            uploadEventMedia(personId, eventId, file),
        onSuccess: (data, variables) => {
            partnersChanged(queryClient, data._also_changed);
            // syncCachedVersions has already moved the cached version to this write's. Put the
            // write's events in the cache with it, so a save built from the cache before the
            // refetch lands still includes the upload instead of passing If-Match and dropping it.
            queryClient.setQueriesData<PersonDetail>({ queryKey: ['person', variables.personId] }, (old) =>
                old && data._version && old._version === data._version
                    ? {
                        ...old,
                        events: data.events as PersonDetail['events'],
                        assets: old.assets.includes(data.filename) ? old.assets : [...old.assets, data.filename],
                    }
                    : old);
        },
        onSettled: (_data, _error, variables) => {
            queryClient.invalidateQueries({ queryKey: ['person', variables.personId] });
            queryClient.invalidateQueries({ queryKey: ['assets'] });
        },
    });
};

export const useLinkAsset = () => {
    const queryClient = useQueryClient();
    return useMutation({
        mutationFn: ({ personId, filename }: { personId: string; filename: string }) =>
            linkAssetToPerson(personId, filename),
        onSettled: (_data, _error, variables) => {
            queryClient.invalidateQueries({ queryKey: ['person', variables.personId] });
            queryClient.invalidateQueries({ queryKey: ['assets'] });
        },
    });
};

export const useUploadGalleryAssets = () => {
    const queryClient = useQueryClient();
    return useMutation<UploadGalleryAssetsResult, Error, File[]>({
        mutationFn: (files: File[]) => uploadGalleryAssets(files),
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: ['assets'] });
        },
    });
};

export const useUnlinkAsset = () => {
    const queryClient = useQueryClient();
    return useMutation({
        mutationFn: ({ personId, filename }: { personId: string; filename: string }) =>
            unlinkAssetFromPerson(personId, filename),
        onSettled: () => {
            // Everyone: a file on a marriage or divorce is unlinked from the partner's copy too
            queryClient.invalidateQueries({ queryKey: ['person'] });
            queryClient.invalidateQueries({ queryKey: ['assets'] });
        },
    });
};


// ── Git history & recovery (§6.12, §7.2) ──────────────────────────────────

export const GIT_STATUS_QUERY_KEY = ['gitStatus'] as const;

/** Shared by Settings and the sidebar's dirty indicator: polls faster while there is work to commit. */
export const useGitStatus = ({ enabled = true }: { enabled?: boolean } = {}) => {
    return useQuery({
        enabled,
        queryKey: GIT_STATUS_QUERY_KEY,
        queryFn: gitApi.status,
        staleTime: 0,
        refetchInterval: (query) => gitStatusPollMs(query.state.data),
    });
};

/**
 * A page of history. Keyed by the HEAD that `useGitStatus` reports, so a commit made
 * elsewhere (the automatic commit after an edit, another user) refetches the log as soon
 * as the polled status sees it.
 */
export const useGitLog = ({ limit, offset }: { limit: number; offset: number }) => {
    const { data: status } = useGitStatus();
    const head = status?.lastCommit?.fullHash ?? null;
    return useQuery({
        queryKey: ['gitLog', head, { limit, offset }],
        queryFn: () => gitApi.log(limit, offset),
        placeholderData: (previous) => previous,
    });
};

/** A commit's file changes; fetched only once `enabled` (a row is first opened). */
export const useGitCommitDetail = (hash: string, enabled: boolean) => {
    return useQuery({
        queryKey: ['gitCommit', hash],
        queryFn: () => gitApi.commit(hash),
        enabled,
        staleTime: Infinity, // a commit never changes
    });
};

export const useSnapshots = () => {
    return useQuery({
        queryKey: ['snapshots'],
        queryFn: gitApi.snapshots,
        select: (data) => data.snapshots,
    });
};

export const useCommitNow = () => {
    const queryClient = useQueryClient();
    return useMutation({
        mutationFn: (message?: string) => gitApi.commitNow(message),
        onSettled: () => {
            queryClient.invalidateQueries({ queryKey: GIT_STATUS_QUERY_KEY });
            queryClient.invalidateQueries({ queryKey: ['gitLog'] });
        },
    });
};

export const useCreateSnapshot = () => {
    const queryClient = useQueryClient();
    return useMutation({
        mutationFn: ({ name, description }: { name: string; description?: string }) =>
            gitApi.createSnapshot(name, description),
        onSettled: () => {
            // A snapshot commits pending writes first
            queryClient.invalidateQueries({ queryKey: ['snapshots'] });
            queryClient.invalidateQueries({ queryKey: GIT_STATUS_QUERY_KEY });
            queryClient.invalidateQueries({ queryKey: ['gitLog'] });
        },
    });
};

export const useDeleteSnapshot = () => {
    const queryClient = useQueryClient();
    return useMutation({
        mutationFn: (name: string) => gitApi.deleteSnapshot(name),
        onSettled: () => {
            queryClient.invalidateQueries({ queryKey: ['snapshots'] });
        },
    });
};

/** Commits that changed one person's file, newest first. */
export const usePersonHistory = (personId: string, { limit, offset }: { limit: number; offset: number }) => {
    const { data: status } = useGitStatus();
    const head = status?.lastCommit?.fullHash ?? null;
    return useQuery({
        queryKey: ['personHistory', personId, head, { limit, offset }],
        queryFn: () => gitApi.personHistory(personId, limit, offset),
        placeholderData: (previous) => previous,
        enabled: !!personId,
    });
};

/**
 * Restore (admin). A person restore is a new commit for one person; a full restore
 * replaces every file and rebuilds the graph, so everything cached is out of date.
 */
export const useRestore = () => {
    const queryClient = useQueryClient();
    return useMutation({
        mutationFn: (body: RestoreRequest) => gitApi.restore(body),
        onSuccess: (result) => {
            if (result.scope === 'full') {
                queryClient.invalidateQueries();
                return;
            }
            // Everyone: marriages and divorces are put back on the partners too
            for (const key of [['person'], ['people'], ['search'], ['graphData'], ['stats'],
                ['personHistory', result.personId], ['gitLog'], GIT_STATUS_QUERY_KEY]) {
                queryClient.invalidateQueries({ queryKey: key });
            }
        },
    });
};

/** Start a branch at HEAD and move onto it (admin): the way out of detached HEAD. */
export const useCreateBranch = () => {
    const queryClient = useQueryClient();
    return useMutation({
        mutationFn: (name: string) => gitApi.createBranch(name),
        onSettled: () => {
            queryClient.invalidateQueries({ queryKey: GIT_STATUS_QUERY_KEY });
        },
    });
};
