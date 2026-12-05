/**
 * Field performance: LCP, INP and CLS with attribution, sampled per page view
 * and tagged with the route template and release, beaconed to /api/vitals
 * (which writes one JSON line per metric to the web server's log).
 *
 * The web-vitals library is loaded after the page is idle so it never
 * competes with the first view.
 */
const SAMPLE_RATE = Number(process.env.NEXT_PUBLIC_VITALS_SAMPLE_RATE ?? "1");
const RELEASE = process.env.NEXT_PUBLIC_RELEASE ?? "dev";

/**
 * Start reporting LCP, INP and CLS for this page view (sampled by NEXT_PUBLIC_VITALS_SAMPLE_RATE). Call once,
 * after hydration.
 */
export function reportWebVitals(): void {
  if (Math.random() >= SAMPLE_RATE) return;
  const start = () => {
    void import("web-vitals/attribution").then(({ onCLS, onINP, onLCP }) => {
      const send = (metric: { name: string; value: number; rating: string; navigationType: string; attribution: object }) => {
        const body = JSON.stringify({
          name: metric.name,
          value: Math.round(metric.name === "CLS" ? metric.value * 1000 : metric.value),
          rating: metric.rating,
          route: location.pathname, // every route here is static, so the path is the template
          release: RELEASE,
          navigationType: metric.navigationType,
          target: targetOf(metric.attribution),
        });
        navigator.sendBeacon("/api/vitals", body);
      };
      onLCP(send);
      onINP(send);
      onCLS(send);
    });
  };
  if ("requestIdleCallback" in window) requestIdleCallback(start);
  else setTimeout(start, 1);
}

function targetOf(attribution: object): string | undefined {
  const a = attribution as { target?: string; interactionTarget?: string; largestShiftTarget?: string };
  return a.target ?? a.interactionTarget ?? a.largestShiftTarget;
}
