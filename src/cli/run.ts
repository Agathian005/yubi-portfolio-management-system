#!/usr/bin/env bun
/**
 * Headless end-to-end run.
 *   bun run src/cli/run.ts [--data data/sample | --generate --clients 50] [--seed 42]
 *                          [--days 504] [--stress 1] [--adversarial] [--strict] [--out out]
 * Exit code 0 if and only if every invariant holds.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Simulation } from "../engine/sim/simulation";
import { parseSimArgs } from "./args";
import { renderSummary } from "./report";

const { out = "out", seeds: _seeds, ...cfg } = parseSimArgs(process.argv.slice(2));

const sim = new Simulation(cfg);
const { summary, clients } = sim.run();
console.log(renderSummary(summary, clients));

mkdirSync(out, { recursive: true });
const path = join(out, `results-${summary.runId}.json`);
writeFileSync(path, JSON.stringify({ summary, clients, compliance: sim.complianceView({ limit: 500 }) }, null, 2));
console.log(`\nwrote ${path}`);
process.exit(summary.invariants.passed ? 0 : 1);
