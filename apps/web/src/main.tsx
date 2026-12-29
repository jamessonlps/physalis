import { locale } from '@physalis/i18n';
import { LinkProvider, ThemeProvider, Toaster, TooltipProvider } from '@physalis/ui';
import { QueryClientProvider } from '@tanstack/react-query';
import { createRouter, RouterProvider } from '@tanstack/react-router';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

import { safeReturnPath } from './api/core/routing';
import { RouterLink } from './containers/router-link';
import { createAppQueryClient } from './data/query-client';
import { resetChat } from './data/session-reset';
import { routeTree } from './routeTree.gen';
import './styles.css';

const queryClient = createAppQueryClient(
  (route) => {
    const back = safeReturnPath(router.state.location.href);
    if (route === '/state/session-expired') void router.navigate({ to: route });
    else void router.navigate({ to: route, search: back === null ? {} : { from: back } });
  },
  resetChat,
);

const router = createRouter({ routeTree, context: { queryClient }, defaultPreload: 'intent', scrollRestoration: true });

declare module '@tanstack/react-router' {
  interface Register {
    router: typeof router;
  }
}

const rootElement = document.getElementById('root');

if (!rootElement) {
  throw new Error('Root element is missing');
}

document.documentElement.lang = locale;

createRoot(rootElement).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <ThemeProvider>
        <TooltipProvider>
          <LinkProvider render={(props) => <RouterLink {...props} />}>
            <RouterProvider router={router} />
          </LinkProvider>
          <Toaster />
        </TooltipProvider>
      </ThemeProvider>
    </QueryClientProvider>
  </StrictMode>,
);
