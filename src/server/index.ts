#!/usr/bin/env bun
/**
 * API server: runs the default simulation at boot (so the dashboard has data
 * immediately and the container log shows the invariant report), then serves
 * the JSON API the web app reads.
 *
 * Env: PORT (3001), HOST (0.0.0.0), DATA_DIR (data/sample; "none" to generate),
 *      SEED, CLIENTS, DAYS, STRESS, ADVERSARIAL, ADVERSARY_INTENSITY.
 */
import { existsSync } from "node:fs";
import { parseSimArgs } from "../cli/args";
import { renderSummary } from "../cli/report";
import { createApp } from "./app";
import { RunStore } from "./store";

const { out: _out, seeds: _seeds, ...base } = parseSimArgs(process.argv.slice(2));
if (base.dataDir && !existsSync(base.dataDir)) {
  console.warn(`${base.dataDir} not found; generating the client book from the seed instead`);
  delete base.dataDir;
}
const store = new RunStore(base);

const summary = store.run();
console.log(renderSummary(summary, store.latest!.clients));
if (!summary.invariants.passed) console.error("\n!! invariant violations detected, see /api/summary");

const port = Number(process.env.PORT ?? 3001);
const hostname = process.env.HOST ?? "0.0.0.0";
createApp(store, base.dataDir ? { sampleDir: base.dataDir } : {}).listen({ port, hostname });
console.log(`\nAPI listening on http://${hostname}:${port}/api (health: /api/health)`);
