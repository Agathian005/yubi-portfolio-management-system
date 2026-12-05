/**
 * Collects web-vitals beacons from the dashboard and writes one JSON line per
 * metric to stdout, where `docker compose logs web` (or any log shipper) picks
 * them up. This more specific route takes precedence over the /api/* proxy.
 */
const METRICS = new Set(["LCP", "INP", "CLS"]);

/** Log one vitals beacon. Answers 204, or 400, 413 or 422 for a bad body, so junk never reaches the log. */
export async function POST(request: Request) {
  const text = await request.text();
  if (text.length > 2_000) return new Response(null, { status: 413 });
  try {
    const m = JSON.parse(text) as Record<string, unknown>;
    if (!METRICS.has(String(m.name)) || typeof m.value !== "number") return new Response(null, { status: 422 });
    console.log(JSON.stringify({ vitals: { name: m.name, value: m.value, rating: m.rating, route: m.route, release: m.release, navigationType: m.navigationType, target: m.target } }));
    return new Response(null, { status: 204 });
  } catch {
    return new Response(null, { status: 400 });
  }
}
