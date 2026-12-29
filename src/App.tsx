import React from 'react';
import { BrowserRouter as Router, Routes, Route } from 'react-router-dom';
import { MutationCache, QueryCache, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AuthProvider } from '@/contexts/AuthContext';
import { UserPreferencesProvider } from '@/contexts/UserPreferencesContext';
import { SubscriptionProvider } from '@/contexts/SubscriptionContext';
import { ThemeProvider } from 'next-themes';
import { Toaster } from '@/components/ui/sonner';
import MainLayout from '@/components/layout/MainLayout';

// Import pages
import Index from '@/pages/Index';
import Auth from '@/pages/Auth';
import TermsPage from '@/pages/Terms';
import ImpressumPage from '@/pages/Impressum';
import PrivacyPage from '@/pages/Privacy';
import AGBPage from '@/pages/AGB';
import WiderrufPage from '@/pages/Widerruf';
import KuendigungPage from '@/pages/Kuendigung';
import PublicLayout from '@/components/layout/PublicLayout';
import { AppErrorBoundary } from '@/components/layout/ErrorBoundary';
import { reportError } from '@/lib/errorReporting';
import { RouteMeta } from '@/lib/seo';

const queryClient = new QueryClient({
  // React Query catches what a query or mutation throws, so it never reaches the global handlers.
  queryCache: new QueryCache({
    onError: (error, { queryKey }) => reportError(error, String(queryKey[0])),
  }),
  mutationCache: new MutationCache({ onError: (error) => reportError(error, 'mutation') }),
  defaultOptions: {
    queries: {
      // Cache data for 5 minutes
      staleTime: 5 * 60 * 1000,
      // Keep cache for 10 minutes
      gcTime: 10 * 60 * 1000,
      // Retry failed requests 2 times
      retry: 2,
      // Don't refetch on window focus by default
      refetchOnWindowFocus: false,
      // Don't refetch on reconnect by default
      refetchOnReconnect: false,
    },
  },
});

function App() {
  return (
    <Router>
      {/* storageKey 'theme' keeps the choice users made with the old toggle; new users follow the system. */}
      <ThemeProvider attribute="class" defaultTheme="system" enableSystem storageKey="theme">
        <AppErrorBoundary>
          <AuthProvider>
            <SubscriptionProvider>
              <UserPreferencesProvider>
                <QueryClientProvider client={queryClient}>
                  <RouteMeta />
                  <div className="min-h-dvh bg-background">
                    <Routes>
                      <Route path="/" element={<Index />} />
                      <Route element={<PublicLayout />}>
                        <Route path="/auth" element={<Auth />} />
                        <Route path="/terms" element={<TermsPage />} />
                        <Route path="/impressum" element={<ImpressumPage />} />
                        <Route path="/privacy" element={<PrivacyPage />} />
                        <Route path="/agb" element={<AGBPage />} />
                        <Route path="/widerruf" element={<WiderrufPage />} />
                        <Route path="/kuendigen" element={<KuendigungPage />} />
                      </Route>
                      <Route path="/*" element={<MainLayout />} />
                    </Routes>
                    <Toaster />
                  </div>
                </QueryClientProvider>
              </UserPreferencesProvider>
            </SubscriptionProvider>
          </AuthProvider>
        </AppErrorBoundary>
      </ThemeProvider>
    </Router>
  );
}

export default App;
