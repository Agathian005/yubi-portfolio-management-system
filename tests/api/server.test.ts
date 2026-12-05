/** The HTTP API end to end: status codes, payload shapes, validation and the one-run-at-a-time guard. */

import { describe, expect, test } from "bun:test";
import type { ClientDetail, ClientRow, ComplianceView, MarketView, RunSummary } from "../../src/contracts/api";
import { createApp } from "../../src/server/app";
import { RunStore } from "../../src/server/store";

const store = new RunStore({ clients: 12, days: 42, warmupDays: 63, seed: 5 });
const app = createApp(store);
const call = (path: string, init?: RequestInit) => app.handle(new Request(`http://local${path}`, init));
const post = (path: string, body: unknown) => call(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

describe("HTTP API", () => {
  test("503 before the first run, then data after", async () => {
    expect((await call("/api/summary")).status).toBe(503);
    const res = await post("/api/run", { seed: 5, data: "generated", clients: 12, days: 42, adversarial: true });
    expect(res.status).toBe(200);
    const s = (await res.json()) as RunSummary;
    expect(s.invariants.passed).toBe(true);
    expect(s.adversary?.attempts).toBeGreaterThan(0);
  });

  test("health, summary, clients, client detail, compliance, market", async () => {
    expect(await (await call("/api/health")).json()).toMatchObject({ ok: true });
    const summary = (await (await call("/api/summary")).json()) as RunSummary;
    expect(summary.aggregateSeries.dates.length).toBe(42);
    const clients = (await (await call("/api/clients")).json()) as ClientRow[];
    expect(clients).toHaveLength(12);
    const detail = (await (await call(`/api/clients/${clients[0]!.id}`)).json()) as ClientDetail;
    expect(detail.series.navCents.length).toBe(42);
    expect(detail.holdings.length).toBeGreaterThan(0);
    const comp = (await (await call("/api/compliance?outcome=REJECTED&limit=5")).json()) as ComplianceView;
    expect(comp.decisions.length).toBeLessThanOrEqual(5);
    for (const d of comp.decisions) expect(d.outcome).toBe("REJECTED");
    const market = (await (await call("/api/market")).json()) as MarketView;
    expect(Object.keys(market.index).length).toBe(market.assets.length);
  });

  test("validation: bad bodies and params are 422, unknown client 404", async () => {
    expect((await post("/api/run", { clients: 100_000 })).status).toBe(422);
    expect((await post("/api/run", { stress: "high" })).status).toBe(422);
    expect((await post("/api/run", { days: 3 })).status).toBe(422);
    expect((await call("/api/compliance?limit=0")).status).toBe(422);
    expect((await call("/api/clients/NOPE")).status).toBe(404);
    expect((await call("/api/nothing")).status).toBe(404);
  });

  test("concurrent run request while busy gets 409", async () => {
    const busy = new RunStore({ clients: 12, days: 21, warmupDays: 63 });
    Object.defineProperty(busy, "running", { value: true, writable: true });
    const res = await createApp(busy).handle(new Request("http://local/api/run", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }));
    expect(res.status).toBe(409);
  });
});
