import type { StoryMediaDeletion } from '@/shared/api/stories';

/** The toast after removing a photo from a story; `permanent` asked to delete the file too. */
export function storyMediaToast(permanent: boolean, result: StoryMediaDeletion): string {
    // The server found the photo no longer in the story, so it checked nothing else
    if (result.notListed) return 'This photo was no longer in this story';
    if (!permanent) return 'Photo removed from story';
    return result.fileDeleted ? 'Photo deleted' : 'Photo removed from story. The file is still used elsewhere, so it was kept.';
}
