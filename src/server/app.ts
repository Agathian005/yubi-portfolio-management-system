/**
 * The Elysia HTTP API over the latest run. Routes are read-only except POST /run. Every query and
 * body is schema-validated; run settings are bounded by the shared RUN_LIMITS.
 */

import { Elysia, t } from "elysia";
import { RUN_LIMITS } from "../contracts/api";
import { ValidationError } from "../engine/domain/universe";
import { BusyError, type Run, type RunStore } from "./store";

const range = (key: keyof typeof RUN_LIMITS) => ({ minimum: RUN_LIMITS[key].min, maximum: RUN_LIMITS[key].max });

const RunBody = t.Object({
  seed: t.Optional(t.Integer(range("seed"))),
  clients: t.Optional(t.Integer(range("clients"))),
  days: t.Optional(t.Integer(range("days"))),
  stress: t.Optional(t.Number(range("stress"))),
  adversarial: t.Optional(t.Boolean()),
  adversaryIntensity: t.Optional(t.Integer(range("adversaryIntensity"))),
  /** "sample" = committed evaluation data; "generated" = synthesize from seed. */
  data: t.Optional(t.Union([t.Literal("sample"), t.Literal("generated")])),
});

/** Serve a run's cached JSON body for a view that never changes once the run is done. */
const cachedJson = (run: Run, key: string, build: () => unknown) =>
  new Response(run.json(key, build), { headers: { "content-type": "application/json" } });

/**
 * The HTTP API under /api: health, summary, clients, one client's detail, the compliance log, the market, and
 * POST /run to start a new run. Errors map to JSON with a stable code and status.
 */
export function createApp(store: RunStore, opts: { sampleDir?: string } = {}) {
  const requireRun = () => {
    const run = store.latest;
    if (!run) throw new NoRunError();
    return run;
  };

  return new Elysia({ prefix: "/api" })
    .error({ NO_RUN: NoRunError, BUSY: BusyError, INVALID_INPUT: ValidationError })
    .onError(({ code, error, set }) => {
      if (code === "NO_RUN") {
        set.status = 503;
        return { error: "no completed run yet" };
      }
      if (code === "BUSY") {
        set.status = 409;
        return { error: error.message };
      }
      if (code === "INVALID_INPUT") {
        set.status = 422;
        return { error: error.message };
      }
      if (code === "VALIDATION") {
        set.status = 422;
        return { error: "invalid request", detail: error.message };
      }
      if (code === "NOT_FOUND") {
        set.status = 404;
        return { error: "not found" };
      }
    })
    .get("/health", () => ({ ok: true, busy: store.busy, latestRun: store.latest?.summary.runId ?? null }))
    .get("/summary", () => {
      const run = requireRun();
      return cachedJson(run, "summary", () => run.summary);
    })
    .get("/clients", () => {
      const run = requireRun();
      return cachedJson(run, "clients", () => run.clients);
    })
    .get(
      "/clients/:id",
      ({ params, status }) => {
        const detail = requireRun().sim.clientDetail(params.id);
        return detail ?? status(404, { error: `unknown client ${params.id}` });
      },
      { params: t.Object({ id: t.String({ minLength: 1, maxLength: 32 }) }) },
    )
    .get(
      "/compliance",
      ({ query }) => requireRun().sim.complianceView(query),
      {
        query: t.Object({
          outcome: t.Optional(t.Union([t.Literal("APPROVED"), t.Literal("RESIZED"), t.Literal("REJECTED")])),
          source: t.Optional(t.String({ maxLength: 32 })),
          reason: t.Optional(t.String({ maxLength: 32 })),
          clientId: t.Optional(t.String({ maxLength: 32 })),
          limit: t.Optional(t.Numeric({ minimum: 1, maximum: 2000 })),
          offset: t.Optional(t.Numeric({ minimum: 0 })),
        }),
      },
    )
    .get("/market", () => {
      const run = requireRun();
      return cachedJson(run, "market", () => run.sim.marketView());
    })
    .post(
      "/run",
      ({ body: { data, ...overrides } }) => store.run({ ...overrides, dataDir: data === "generated" ? undefined : opts.sampleDir }),
      { body: RunBody },
    );
}

/** A data endpoint was called before any run finished (the API answers 503). */
export class NoRunError extends Error {
  constructor() {
    super("no completed run yet");
    this.name = "NoRunError";
  }
}
