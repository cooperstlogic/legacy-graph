import { expect, it } from 'vitest';
import { useFocalStore } from '@/shared/store/focalStore';
import { useMapPrefsStore } from './prefsStore';
import { useTimeStore } from './timeStore';
import { showPersonOnMap } from './showPersonOnMap';

it('shows all of the person\'s events, and undoing it puts everything back', () => {
    useFocalStore.setState({ focalPersonId: 'a' });
    useMapPrefsStore.setState({ scope: 'all', eventTypes: ['marriage'] });
    useTimeStore.setState({ windowStart: 1850, windowEnd: 1870, extentSeeded: true, isPlaying: true });

    const undo = showPersonOnMap('b', { from: 1921, to: 1963 });
    expect(useFocalStore.getState().focalPersonId).toBe('b');
    expect(useMapPrefsStore.getState()).toMatchObject({ scope: 'focal', eventTypes: null });
    expect(useTimeStore.getState()).toMatchObject({ windowStart: 1921, windowEnd: 1963, isPlaying: false });

    undo();
    expect(useFocalStore.getState().focalPersonId).toBe('a');
    expect(useMapPrefsStore.getState()).toMatchObject({ scope: 'all', eventTypes: ['marriage'] });
    expect(useTimeStore.getState()).toMatchObject({ windowStart: 1850, windowEnd: 1870, isPlaying: true });
});
