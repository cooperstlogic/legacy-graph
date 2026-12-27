import { useFocalStore } from '@/shared/store/focalStore';
import { forgetMapCamera } from '@/shared/lib/mapCamera';
import { useMapPrefsStore } from './prefsStore';
import { seedWindowFromUrl, useTimeStore } from './timeStore';

/** Sets the map to all of a person's events in these years (View on map, SPECIFICATION.md §6.5.3),
 *  whatever it showed before. Returns what puts that back. */
export function showPersonOnMap(id: string, years: { from: number; to: number }): () => void {
    const { focalPersonId } = useFocalStore.getState();
    const { scope, eventTypes } = useMapPrefsStore.getState();
    const { windowStart, windowEnd, extentSeeded, isPlaying } = useTimeStore.getState();

    useFocalStore.getState().setFocal(id);
    // A filter chosen for something else could hide every one of them
    useMapPrefsStore.setState({ scope: 'focal', eventTypes: null });
    seedWindowFromUrl(years.from, years.to);
    useTimeStore.setState({ isPlaying: false });
    forgetMapCamera();

    return () => {
        useFocalStore.getState().setFocal(focalPersonId);
        useMapPrefsStore.setState({ scope, eventTypes });
        useTimeStore.setState({ windowStart, windowEnd, extentSeeded, isPlaying });
    };
}
