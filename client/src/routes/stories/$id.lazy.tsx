import { createLazyFileRoute } from '@tanstack/react-router';
import { StoryDetailPage } from '@/features/stories/StoryDetailPage';

export const Route = createLazyFileRoute('/stories/$id')({
    component: StoryDetailRoute,
});

function StoryDetailRoute() {
    const { id } = Route.useParams();
    // A page per story: nothing of one (text, unsaved state) is left for the next
    return <StoryDetailPage key={id} id={id} />;
}
