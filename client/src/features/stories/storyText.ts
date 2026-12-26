import type { CreateStoryInput, FullStory, UpdateStoryInput } from '@/shared/api/stories';
import type { Place } from '@/shared/api/people';

/** The fields of a story the editor writes, besides its text. */
export interface FrontmatterState {
    title: string;
    date: string;
    place: Place | undefined;
    isPrivate: boolean;
}

export function frontmatterOf({ metadata }: FullStory): FrontmatterState {
    return {
        title: metadata.title ?? '',
        date: metadata.date ?? '',
        place: metadata.place,
        isPrivate: metadata.private ?? false,
    };
}

/** The server can return a place's fields in another order than they were sent. */
function samePlace(a: Place | null | undefined, b: Place | null | undefined): boolean {
    const fields = (place: Place | null | undefined) =>
        JSON.stringify(Object.entries(place ?? {}).filter(([, value]) => value !== undefined).sort(([x], [y]) => (x < y ? -1 : 1)));
    return fields(a) === fields(b);
}

/** Whether `story` is what saving `data` over `before` gives, in everything the editor writes
 *  (photos can differ). What `data` leaves out is as before. */
export function isSaveOf(story: FullStory, data: UpdateStoryInput, before: FullStory): boolean {
    const now = frontmatterOf(story);
    const was = frontmatterOf(before);
    return story.content.trim() === (data.content ?? before.content).trim()
        && now.title.trim() === (data.title ?? was.title).trim()
        && now.date === (data.date === undefined ? was.date : data.date ?? '')
        && samePlace(now.place, data.place === undefined ? was.place : data.place)
        && now.isPrivate === (data.private ?? was.isPrivate);
}

/** Whether `story` is what creating one with `data` gives, in everything the editor writes. */
export function isCreatedFrom(story: FullStory, { title, content = '', date, place, private: isPrivate = false }: CreateStoryInput): boolean {
    return isSaveOf(story, { title, content, date: date ?? null, place: place ?? null, private: isPrivate }, story);
}

/** Whether everything the editor writes is the same in both (their photos can differ). */
export function sameText(a: FullStory, b: FullStory): boolean {
    return isSaveOf(a, {}, b);
}
