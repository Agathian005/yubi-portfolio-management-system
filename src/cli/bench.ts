#!/usr/bin/env bun
/**
 * Benchmarks: out-of-sample robustness and scaling.
 *   bun run src/cli/bench.ts [--seeds 20] [--out out]
 *
 * 1. Robustness sweep: N fresh seeds (new universe, client book and market path
 *    each), stress ∈ {0.5, 1, 2, 3}, half of them adversarial. Reports invariant
 *    pass rate and the distribution of risk-adjusted outcomes.
 * 2. Scaling: 50 → 500 → 2000 clients over one year: throughput and latency.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fmtPct } from "../engine/core/money";
import { percentile } from "../engine/core/stats";
import { Simulation } from "../engine/sim/simulation";
import { parseSimArgs } from "./args";

const { seeds = 20, out = "out" } = parseSimArgs(process.argv.slice(2), {});

const stressLevels = [0.5, 1, 2, 3];
const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
const pctText = (x: number) => fmtPct(x);

console.log(`Robustness sweep: ${seeds} seeds × 50 clients × 504 days (fresh universe/clients/market per seed)`);
const sweep = Array.from({ length: seeds }, (_, k) => {
  const seed = 1000 + k * 7919;
  const stress = stressLevels[k % stressLevels.length]!;
  const adversarial = k % 2 === 1;
  // No data dir: each seed generates its own universe and client book.
  const { summary: s } = new Simulation({ seed, stress, adversarial, clients: 50, days: 504 }).run();
  const row = {
    seed,
    stress,
    adversarial,
    passed: s.invariants.passed,
    violations: sum(Object.values(s.invariants.violationsByCode)),
    fillsAudited: s.invariants.checks.fillsAudited,
    hostileAttempts: s.adversary?.attempts ?? 0,
    passiveEpisodes: s.passive.episodes,
    maxDaysToCure: s.passive.maxDaysToCure,
    medianSharpe: s.performance.medianSharpe,
    medianCagr: s.performance.medianCagr,
    medianVol: s.performance.medianVol,
    medianMaxDD: s.performance.medianMaxDrawdown,
    withinDDTolerance: s.performance.pctClientsWithinDrawdownTolerance,
    excessVsPolicy: s.performance.medianExcessVsBenchmark,
    turnover: s.performance.annualTurnoverMedian,
    crisisDays: s.market.regimeDays.CRISIS,
    totalMs: s.timing.totalMs,
    dayP99Ms: s.timing.perDayMs.p99,
  };
  console.log(
    `  seed ${seed} stress ${stress} ${adversarial ? "ADV" : "   "} | ${row.passed ? "PASS" : "FAIL"} | fills ${row.fillsAudited} hostile ${row.hostileAttempts} | Sharpe ${row.medianSharpe.toFixed(2)} vol ${pctText(row.medianVol)} maxDD ${pctText(row.medianMaxDD)} | ${row.totalMs.toFixed(0)}ms`,
  );
  return row;
});

type SweepRow = (typeof sweep)[number];
const col = (pick: (r: SweepRow) => number) => sweep.map(pick);
const agg = {
  runs: sweep.length,
  passRate: sweep.filter((r) => r.passed).length / sweep.length,
  totalViolations: sum(col((r) => r.violations)),
  fillsAudited: sum(col((r) => r.fillsAudited)),
  hostileAttempts: sum(col((r) => r.hostileAttempts)),
  sharpe: { p10: percentile(col((r) => r.medianSharpe), 10), p50: percentile(col((r) => r.medianSharpe), 50), p90: percentile(col((r) => r.medianSharpe), 90) },
  vol: { p50: percentile(col((r) => r.medianVol), 50) },
  maxDD: { p50: percentile(col((r) => r.medianMaxDD), 50), p90: percentile(col((r) => r.medianMaxDD), 90) },
  withinDDTolerance: { min: Math.min(...col((r) => r.withinDDTolerance)), p50: percentile(col((r) => r.withinDDTolerance), 50) },
  excessVsPolicy: { p50: percentile(col((r) => r.excessVsPolicy), 50) },
  turnover: { p50: percentile(col((r) => r.turnover), 50) },
  runMs: { p50: percentile(col((r) => r.totalMs), 50), max: Math.max(...col((r) => r.totalMs)) },
};
console.log("\nSweep aggregate:", JSON.stringify(agg, null, 2));

console.log("\nScaling (252 days, seed 7, stress 1):");
const scaling = [50, 500, 2000].map((clients) => {
  const { summary: s } = new Simulation({ seed: 7, clients, days: 252 }).run();
  const row = {
    clients,
    passed: s.invariants.passed,
    totalMs: s.timing.totalMs,
    clientDaysPerSec: s.timing.clientDaysPerSec,
    dayP50Ms: s.timing.perDayMs.p50,
    dayP95Ms: s.timing.perDayMs.p95,
    dayP99Ms: s.timing.perDayMs.p99,
    optP50Ms: s.pm.optimizerMs.p50,
    optP99Ms: s.pm.optimizerMs.p99,
    rssMb: process.memoryUsage().rss / 1e6,
  };
  console.log(
    `  ${String(clients).padStart(5)} clients | ${row.passed ? "PASS" : "FAIL"} | ${(row.totalMs / 1000).toFixed(2)}s | ${Math.round(row.clientDaysPerSec).toLocaleString()} client-days/s | day p50 ${row.dayP50Ms.toFixed(1)}ms p99 ${row.dayP99Ms.toFixed(1)}ms | opt p50 ${row.optP50Ms.toFixed(2)}ms p99 ${row.optP99Ms.toFixed(2)}ms | rss ${row.rssMb.toFixed(0)}MB`,
  );
  return row;
});

mkdirSync(out, { recursive: true });
const env = { bun: Bun.version, platform: `${process.platform}-${process.arch}`, cpus: navigator.hardwareConcurrency };
writeFileSync(join(out, "bench.json"), JSON.stringify({ env, sweep, aggregate: agg, scaling }, null, 2));
console.log(`\nwrote ${join(out, "bench.json")} (${JSON.stringify(env)})`);
process.exit(agg.passRate === 1 ? 0 : 1);
