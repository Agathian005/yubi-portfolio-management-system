/**
 * Backend-for-frontend proxy: the browser only talks to this origin; the Next
 * server forwards to the Elysia API (API_URL, read at request time so the same
 * image works in docker-compose and locally).
 */
const upstream = () => process.env.API_URL ?? "http://localhost:3001";

async function forward(request: Request, path: string[]): Promise<Response> {
  const url = new URL(request.url);
  const target = `${upstream()}/api/${path.map(encodeURIComponent).join("/")}${url.search}`;
  try {
    const res = await fetch(target, {
      method: request.method,
      headers: { "content-type": request.headers.get("content-type") ?? "application/json" },
      body: request.method === "GET" ? undefined : await request.text(),
      cache: "no-store",
      signal: AbortSignal.timeout(170_000),
    });
    return new Response(res.body, { status: res.status, headers: { "content-type": res.headers.get("content-type") ?? "application/json" } });
  } catch (e) {
    return Response.json({ error: `API unreachable at ${upstream()}: ${(e as Error).message}` }, { status: 502 });
  }
}

/** Forward a GET under /api/* to the API. */
export async function GET(request: Request, ctx: { params: Promise<{ path: string[] }> }) {
  return forward(request, (await ctx.params).path);
}

/** Forward a POST under /api/* (starting a run) to the API. */
export async function POST(request: Request, ctx: { params: Promise<{ path: string[] }> }) {
  return forward(request, (await ctx.params).path);
}
