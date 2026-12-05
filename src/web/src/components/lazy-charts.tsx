"use client";

import { lazy, Suspense, type ComponentType } from "react";
import { Skeleton } from "@/components/ui/skeleton";

// Recharts is the heaviest thing in the app, so charts load after the page is
// usable. preloadCharts() warms the same import() on navigation intent.
const load = () => import("./charts");
/** Start downloading the chart code without rendering anything. */
export const preloadCharts = () => void load();

type Charts = Awaited<ReturnType<typeof load>>;

/** Wraps a lazily loaded chart in a skeleton of the same height, so nothing shifts when it arrives. */
function lazyChart<P extends object>(pick: (charts: Charts) => ComponentType<P>, height: number) {
  const Chart = lazy(() => load().then((charts) => ({ default: pick(charts) })));
  return function LazyChart(props: P) {
    return (
      <Suspense fallback={<Skeleton className="w-full" style={{ height }} />}>
        <Chart {...props} />
      </Suspense>
    );
  };
}

/** Firm assets over time with regimes shaded. Loads on demand; see charts.tsx for each chart's props. */
export const AumChart = lazyChart((c) => c.AumChart, 288);
/** An account's time-weighted return against its policy benchmark. */
export const PerformanceChart = lazyChart((c) => c.PerformanceChart, 256);
/** An account's fall from its peak, with the client's tolerance marked. */
export const DrawdownChart = lazyChart((c) => c.DrawdownChart, 160);
/** An account's allocation by asset group over time. */
export const AllocationChart = lazyChart((c) => c.AllocationChart, 256);
/** Counts of compliance stops, by reason. */
export const ReasonBars = lazyChart((c) => c.ReasonBars, 80);
/** Price indexes for the chosen products, with regimes shaded. */
export const PriceChart = lazyChart((c) => c.PriceChart, 352);
