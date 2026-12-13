import { Component, type ErrorInfo, type ReactNode } from 'react';
import { Navigate } from 'react-router';

interface AppErrorBoundaryProps {
  children: ReactNode;
}

interface AppErrorBoundaryState {
  hasError: boolean;
}

export default class AppErrorBoundary extends Component<
  AppErrorBoundaryProps,
  AppErrorBoundaryState
> {
  state: AppErrorBoundaryState = { hasError: false };

  static getDerivedStateFromError(): AppErrorBoundaryState {
    return { hasError: true };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('[app] Unhandled route rendering error:', error, info.componentStack);
  }

  render() {
    if (this.state.hasError) {
      if (window.location.pathname !== '/') {
        return <Navigate to="/" replace />;
      }

      return (
        <main className="flex min-h-screen flex-col items-center justify-center gap-3 px-6 text-center">
          <h1 className="text-xl font-semibold">This page could not be loaded.</h1>
          <p className="text-sm text-muted-foreground">Return to the homepage or reload the application.</p>
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="rounded-lg bg-amber-500 px-4 py-2 text-sm font-semibold text-zinc-950"
          >
            Reload application
          </button>
        </main>
      );
    }

    return this.props.children;
  }
}
