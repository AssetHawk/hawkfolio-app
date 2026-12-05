import { Suspense } from 'react';
import { renderApp } from 'modelence/client';
import { toast, Toaster } from 'react-hot-toast';
import { RouterProvider } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

import { router } from './router';
import favicon from './assets/favicon.svg';
import './index.css';
import LoadingSpinner from './components/LoadingSpinner';
import { Seo } from './components/Seo';
import { TooltipProvider } from './components/ui/Tooltip';
import { AppErrorBoundary } from './components/ErrorScreen';
import { CurrencyProvider } from './lib/currency';

const queryClient = new QueryClient();

function App() {
  return (
    /*
     * Outermost, above the tooltip provider and the router alike. Route-level
     * `errorElement` covers every page; this covers the shell those pages are
     * mounted inside, which is the case that produces a genuinely empty screen.
     */
    <AppErrorBoundary>
      <TooltipProvider delay={150}>
        <Suspense fallback={<LoadingSpinner fullScreen />}>
          {/* Site-wide SEO defaults; pages can override via <Page seo={{...}}> */}
          <Seo />
          <Toaster
            position="top-right"
            toastOptions={{
              // Mirrors the tokens in index.css (navy-light / bone / line-bright /
              // gold / loss). react-hot-toast styles inline, so these can't be
              // Tailwind classes — keep them in sync by hand when the palette moves.
              style: {
                background: '#152D4D',
                color: '#F4EFE0',
                border: '1px solid #294B75',
                borderRadius: '10px',
                fontFamily: "'Manrope', ui-sans-serif, system-ui, sans-serif",
                fontSize: '14px',
              },
              success: { iconTheme: { primary: '#D4AF37', secondary: '#071A2E' } },
              error: { iconTheme: { primary: '#DE6A62', secondary: '#071A2E' } },
            }}
          />
          <RouterProvider router={router} />
        </Suspense>
      </TooltipProvider>
    </AppErrorBoundary>
  );
}

renderApp({
  routesElement: (
    <QueryClientProvider client={queryClient}>
      {/* Inside the query client — it reads the preference — and outside the
          router, so a navigation never remounts it and re-flashes USD. */}
      <CurrencyProvider>
        <App />
      </CurrencyProvider>
    </QueryClientProvider>
  ),
  errorHandler: (error) => {
    toast.error(error.message);
  },
  loadingElement: <LoadingSpinner fullScreen />,
  favicon,
});
