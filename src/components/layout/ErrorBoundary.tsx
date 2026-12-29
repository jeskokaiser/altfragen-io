import React from 'react';
import { useLocation } from 'react-router-dom';
import { RotateCw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader } from '@/components/ui/card';
import Footer from '@/components/Footer';
import { reportError } from '@/lib/errorReporting';

/** Uses no app context: it must still render when a provider is what failed. */
const ErrorPage = () => (
  <div className="px-4 py-12 md:px-6 md:py-20">
    <Card role="alert" className="mx-auto max-w-xl">
      <CardHeader className="space-y-2">
        <p className="font-mono text-xs uppercase tracking-[0.08em] text-primary">Fehler</p>
        <h1 className="text-2xl font-semibold leading-tight md:text-3xl">
          Etwas ist schiefgelaufen
        </h1>
      </CardHeader>
      <CardContent className="space-y-6">
        <p className="text-muted-foreground">
          Diese Seite lässt sich gerade nicht anzeigen. Lade sie neu. Kommt der Fehler wieder,
          schreib uns an{' '}
          <a href="mailto:hallo@altfragen.io" className="text-primary underline">
            hallo@altfragen.io
          </a>
          .
        </p>
        <div className="flex flex-wrap gap-3">
          <Button onClick={() => window.location.reload()}>
            <RotateCw aria-hidden="true" />
            Seite neu laden
          </Button>
          <Button asChild variant="outline">
            {/* Not a <Link>: a full load also clears whatever state broke the page. */}
            <a href="/">Zur Startseite</a>
          </Button>
        </div>
      </CardContent>
    </Card>
  </div>
);

interface BoundaryProps {
  pathname: string;
  fallback: React.ReactNode;
  children: React.ReactNode;
}

export class ErrorBoundary extends React.Component<BoundaryProps, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error: unknown) {
    // React does not pass a caught error on to the global handlers.
    reportError(error, 'render');
  }

  componentDidUpdate(prevProps: BoundaryProps, prevState: { failed: boolean }) {
    // Leaving the broken page ends the error. `prevState`: not one the new page has just thrown.
    if (prevState.failed && this.state.failed && prevProps.pathname !== this.props.pathname) {
      this.setState({ failed: false });
    }
  }

  render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

/** Around the pages inside a layout: header and footer stay usable when a page fails to render. */
export const PageErrorBoundary = ({ children }: { children: React.ReactNode }) => (
  <ErrorBoundary pathname={useLocation().pathname} fallback={<ErrorPage />}>
    {children}
  </ErrorBoundary>
);

/**
 * Around the whole app, for what no page boundary catches: providers, layouts, the landing page.
 * Belongs inside ThemeProvider, or a crash on the first render shows it without dark mode.
 */
export const AppErrorBoundary = ({ children }: { children: React.ReactNode }) => (
  <ErrorBoundary
    pathname={useLocation().pathname}
    fallback={
      <div className="flex min-h-dvh flex-col bg-background">
        <main className="flex-1">
          <ErrorPage />
        </main>
        {/* "Verträge hier kündigen" must be reachable from every page (§ 312k BGB). */}
        <Footer />
      </div>
    }
  >
    {children}
  </ErrorBoundary>
);
