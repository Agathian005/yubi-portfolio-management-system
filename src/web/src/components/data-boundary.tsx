"use client";

/** Loading and error handling for any section that reads API data. */

import { QueryErrorResetBoundary } from "@tanstack/react-query";
import { Component, Suspense, useSyncExternalStore, type ReactNode } from "react";
import { ErrorNote, Loading } from "./bits";

const noop = () => () => {};
/** False while prerendering and hydrating, true after: data queries only ever run in the browser. */
const useInBrowser = () => useSyncExternalStore(noop, () => true, () => false);

/**
 * Wrap anything that reads data with useSuspenseQuery. Shows the fallback until
 * the data arrives and a retryable error if it fails, without blocking the rest
 * of the page, so secondary panels get their own boundary.
 */
export function DataBoundary({ children, fallback = <Loading /> }: { children: ReactNode; fallback?: ReactNode }) {
  const inBrowser = useInBrowser();
  if (!inBrowser) return fallback;
  return (
    <QueryErrorResetBoundary>
      {({ reset }) => (
        <ErrorBoundary onReset={reset}>
          <Suspense fallback={fallback}>{children}</Suspense>
        </ErrorBoundary>
      )}
    </QueryErrorResetBoundary>
  );
}

class ErrorBoundary extends Component<{ children: ReactNode; onReset: () => void }, { error: Error | null }> {
  state = { error: null as Error | null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  retry = () => {
    this.props.onReset();
    this.setState({ error: null });
  };

  render() {
    return this.state.error ? <ErrorNote error={this.state.error.message} onRetry={this.retry} /> : this.props.children;
  }
}
