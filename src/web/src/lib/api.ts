import { QueryClient, queryOptions } from "@tanstack/react-query";
import type { ClientDetail, ClientRow, ComplianceView, MarketView, RunSummary } from "@contracts/api";

// The browser only talks to this origin; /api/* is proxied to the Elysia API.
async function get<T>(path: string): Promise<T> {
  const res = await fetch(`/api${path}`);
  if (!res.ok) throw new Error(`${res.status} ${(await res.text()).slice(0, 200)}`);
  return res.json() as Promise<T>;
}

/** POST JSON to the API and return the parsed reply. Throws with the API's error message on a non-2xx status. */
export async function post<T>(path: string, body: unknown): Promise<T> {
  const res = await fetch(`/api${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((json as { error?: string }).error ?? `HTTP ${res.status}`);
  return json as T;
}

// One client for the whole app. Data only changes when someone re-runs the
// simulation, so a short stale time lets hover-prefetched data be used as-is.
export const queryClient = new QueryClient({
  defaultOptions: { queries: { staleTime: 10_000, refetchOnWindowFocus: false, retry: 1 } },
});

/** Filters for the compliance decision log; an omitted field matches everything. */
export interface ComplianceFilter {
  outcome?: string;
  source?: string;
  reason?: string;
}

/** One definition per API resource; the key is the path, so prefetch, preload and invalidation all agree. */
function resource<T>(path: string) {
  return queryOptions({ queryKey: ["api", path] as const, queryFn: () => get<T>(path) });
}

/** The log opens on rejections: they are what a reviewer wants to see first. */
export const DEFAULT_COMPLIANCE_FILTER: ComplianceFilter = { outcome: "REJECTED" };

/** The query string for a compliance log request (at most 500 rows). */
export function complianceSearch(filter: ComplianceFilter): string {
  const params = new URLSearchParams({ limit: "500" });
  for (const [key, value] of Object.entries(filter)) if (value) params.set(key, value);
  return params.toString();
}

/** Query options for every API resource the pages read. Use these rather than building keys by hand. */
export const queries = {
  summary: () => resource<RunSummary>("/summary"),
  clients: () => resource<ClientRow[]>("/clients"),
  client: (id: string) => resource<ClientDetail>(`/clients/${id}`),
  market: () => resource<MarketView>("/market"),
  compliance: (filter: ComplianceFilter) => resource<ComplianceView>(`/compliance?${complianceSearch(filter)}`),
};

/** The data each page needs before it can show anything. */
const ROUTE_DATA: Record<string, () => Array<{ queryKey: readonly ["api", string] }>> = {
  // The overview's headroom strip draws every account, so it needs the client list too.
  "/": () => [queries.summary(), queries.clients()],
  "/clients": () => [queries.clients()],
  "/compliance": () => [queries.compliance(DEFAULT_COMPLIANCE_FILTER)],
  "/market": () => [queries.market()],
};

/** Warm a page's data on intent (hover, keyboard focus, touchstart on its link). */
export function prefetchRoute(href: string): void {
  for (const { queryKey } of ROUTE_DATA[href]?.() ?? []) void queryClient.prefetchQuery(resource(queryKey[1]));
}

/** API paths a page should start fetching while its JavaScript downloads (emitted as <link rel=preload>). */
export function routeDataPaths(href: string): string[] {
  return (ROUTE_DATA[href]?.() ?? []).map(({ queryKey }) => `/api${queryKey[1]}`);
}

// Formatting (formatters are built once; these run for every table cell)
const USD = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });
const USD_COMPACT = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", notation: "compact", maximumFractionDigits: 1 });
const USD_CENTS = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
const NUMBER = new Intl.NumberFormat("en-US");
const SHARES = new Intl.NumberFormat("en-US", { maximumFractionDigits: 3 });

/** Cents as whole dollars, e.g. $1,234; `compact` gives $1.2K or $1.2M. */
export const usd = (cents: number, compact = false) => (compact ? USD_COMPACT : USD).format(cents / 100);
/** Unit prices keep their cents. */
export const price = (cents: number) => USD_CENTS.format(cents / 100);
/** A fraction as a percentage, e.g. 0.123 as 12.3%. */
export const pct = (x: number, digits = 1) => `${(x * 100).toFixed(digits)}%`;
/** An integer with thousands separators. */
export const num = (x: number) => NUMBER.format(x);
/** Milli-shares as shares, with up to three decimals. */
export const shares = (milli: number) => SHARES.format(milli / 1000);
/** "FIXED_INCOME" → "fixed income" */
export const label = (code: string) => code.replace(/_/g, " ").toLowerCase();

/** Keep ~n points for charts (endpoints preserved). */
export function downsample<T>(xs: T[], n = 260): T[] {
  if (xs.length <= n) return xs;
  const step = (xs.length - 1) / (n - 1);
  return Array.from({ length: n }, (_, i) => xs[Math.round(i * step)] as T);
}
