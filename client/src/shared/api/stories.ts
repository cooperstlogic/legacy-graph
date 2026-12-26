import { apiFetch } from './client';
import { ApiError, throwApiError } from './errors';
import { noteWriteFromResponse, versionedFetch, type BaseVersion } from './versions';
import type { Place } from './people';

export interface StoryMetadata {
    title: string;
    date?: string;
    place?: Place;
    private: boolean;
    people: string[];
    tags: string[];
    assets: string[];
    created_at?: string;
    modified_at?: string;
}

export interface StoryFeedItem {
    id: string;
    title: string;
    date?: string;
    place?: Place;
    people: string[];
    excerpt: string;
    firstAsset?: string;
    private: boolean;
    created_at?: string;
    modified_at?: string;
}

export interface FullStory {
    id: string;
    metadata: StoryMetadata;
    content: string;
    mentions: string[];
    /** Version of the story file, for If-Match (§5.5). */
    _version?: string;
}

export interface PaginatedStoriesResponse {
    stories: StoryFeedItem[];
    totalCount: number;
}

export interface CreateStoryInput {
    title: string;
    content?: string;
    date?: string;
    place?: Place;
    people?: string[];
    tags?: string[];
    private?: boolean;
}

/** Sent with every try at creating one new story, so that the server makes it once (§5.5). */
export const newCreateKey = (): string =>
    // Not crypto.randomUUID: there is none without HTTPS
    Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('');

export interface UpdateStoryInput {
    title?: string;
    content?: string;
    /** null removes the date or place; left out, the story keeps what it has. */
    date?: string | null;
    place?: Place | null;
    people?: string[];
    tags?: string[];
    assets?: string[];
    private?: boolean;
}

/** Outcome of removing media from a story. `notListed`: the story no longer had it. */
export interface StoryMediaDeletion {
    fileDeleted: boolean;
    notListed: boolean;
}

export const storiesApi = {
    getStories: (params?: { limit?: number; offset?: number; sort?: string; personIds?: string[]; q?: string }) => {
        const searchParams = new URLSearchParams();
        if (params?.limit !== undefined) searchParams.append('limit', String(params.limit));
        if (params?.offset !== undefined) searchParams.append('offset', String(params.offset));
        if (params?.sort) searchParams.append('sort', params.sort);
        if (params?.personIds && params.personIds.length > 0)
            searchParams.append('personIds', params.personIds.join(','));
        if (params?.q) searchParams.append('q', params.q);
        const qs = searchParams.toString();
        return apiFetch<PaginatedStoriesResponse>(`/stories${qs ? `?${qs}` : ''}`);
    },

    getStory: (id: string) => apiFetch<FullStory>(`/stories/${id}`),

    /** Returns the story made with `createKey` before, as it is now, if there is one: then
     *  `madeBefore`, and it need not be what `data` says. */
    createStory: async (data: CreateStoryInput, createKey: string): Promise<{ story: FullStory; madeBefore: boolean }> => {
        const response = await fetch('/api/stories', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ ...data, create_key: createKey }),
        });
        if (!response.ok) await throwApiError(response);
        const story: FullStory = await response.json();
        noteWriteFromResponse('story', story.id, response);
        return { story, madeBefore: response.status === 200 };
    },

    /** PUT with If-Match: `baseVersion` is the version the change was made from (§5.5). */
    updateStory: async (id: string, data: UpdateStoryInput, baseVersion?: BaseVersion): Promise<FullStory> => {
        const response = await versionedFetch('story', id, `/api/stories/${encodeURIComponent(id)}`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(data),
        }, { ifMatch: baseVersion });
        return response.json();
    },

    /** Done too when it is gone already, such as by an earlier try whose answer was lost. */
    deleteStory: (id: string) =>
        apiFetch<void>(`/stories/${encodeURIComponent(id)}`, { method: 'DELETE' }).catch((error) => {
            if (!(error instanceof ApiError && error.status === 404)) throw error;
        }),

    /** Deletes the story made with `createKey`, if there is one: for when its id may not be known. */
    deleteCreated: (createKey: string) =>
        apiFetch<void>(`/stories/created/${createKey}`, { method: 'DELETE' }),

    /** Removes the media from the story. `permanent` (admin only) also deletes the file
     *  unless a person, event or other story still uses it; `fileDeleted` says whether it did. */
    deleteStoryMedia: async (id: string, filename: string, permanent = false): Promise<StoryMediaDeletion> => {
        try {
            const response = await versionedFetch('story', id,
                `/api/stories/${encodeURIComponent(id)}/media/${encodeURIComponent(filename)}${permanent ? '?permanent=true' : ''}`,
                { method: 'DELETE' });
            const body = await response.json().catch(() => ({})) as { fileDeleted?: boolean };
            return { fileDeleted: body.fileDeleted === true, notListed: false };
        } catch (error) {
            // Already gone from the story (e.g. removed in another tab): nothing was checked
            if (error instanceof ApiError && error.status === 404) return { fileDeleted: false, notListed: true };
            throw error;
        }
    },

    uploadMedia: async (id: string, file: File, signal?: AbortSignal): Promise<FullStory> => {
        const formData = new FormData();
        formData.append('file', file);
        const response = await versionedFetch('story', id, `/api/stories/${encodeURIComponent(id)}/media`, {
            method: 'PUT',
            body: formData,
            signal,
        });
        return response.json();
    },
};
