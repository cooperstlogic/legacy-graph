import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { MutationCache, QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { RouterProvider, createRouter } from '@tanstack/react-router'
import { routeTree } from './routeTree.gen'
import './index.css'
import { recordLocation, startTrail } from './shared/lib/navTrail'
import { GIT_STATUS_QUERY_KEY, syncCachedVersions } from './shared/api/hooks'

const queryClient: QueryClient = new QueryClient({
  // Any write may leave changes to commit, or change the people count: refresh the git status
  // (the navigation's dot, Settings) and the stats (the navigation's status indicator).
  // Not awaited: a write would report its result only after them, and the next save could then
  // meet a conflict before knowing that the one before it had failed (§5.5)
  mutationCache: new MutationCache({
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: GIT_STATUS_QUERY_KEY });
      void queryClient.invalidateQueries({ queryKey: ['stats'] });
    },
  }),
  defaultOptions: {
    // A write is tried, and so fails and says so, also while the browser reports being offline.
    // By default it would wait for the connection without a word, and then run whatever the user
    // has done since (§5.5)
    mutations: { networkMode: 'always' },
    queries: {
      refetchOnWindowFocus: false,
      staleTime: 60 * 1000 // 1 minute stale time by default
    }
  }
});

syncCachedVersions(queryClient);

const router = createRouter({ routeTree })

// Where the back links lead (PageShell)
startTrail(router.history.location)
router.history.subscribe(({ location, action }) => recordLocation(location, action.type))

declare module '@tanstack/react-router' {
  interface Register {
    router: typeof router
  }
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  </StrictMode>,
)
