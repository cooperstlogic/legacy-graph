import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { MutationCache, QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { RouterProvider, createRouter } from '@tanstack/react-router'
import { routeTree } from './routeTree.gen'
import './index.css'
import { GIT_STATUS_QUERY_KEY, syncCachedVersions } from './shared/api/hooks'

const queryClient: QueryClient = new QueryClient({
  // Any write may leave changes to commit: refresh the git status (sidebar dot, Settings)
  mutationCache: new MutationCache({
    onSettled: () => queryClient.invalidateQueries({ queryKey: GIT_STATUS_QUERY_KEY }),
  }),
  defaultOptions: {
    queries: {
      refetchOnWindowFocus: false,
      staleTime: 60 * 1000 // 1 minute stale time by default
    }
  }
});

syncCachedVersions(queryClient);

const router = createRouter({ routeTree })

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
