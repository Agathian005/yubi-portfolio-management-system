import { expect } from "bun:test";
import type { RunSummary } from "../src/contracts/api";
import { Simulation } from "../src/engine/sim/simulation";
import type { SimConfig } from "../src/engine/sim/config";

/** A small, fast simulation for tests: 16 clients, one quarter, half a year of warm-up history. */
export function sim(overrides: Partial<SimConfig> = {}): Simulation {
  return new Simulation({ clients: 16, days: 63, warmupDays: 126, ...overrides });
}

/** Runs one day by hand: opens it, calls `during` (trade, attack, inspect), then closes it. */
export function runDay(s: Simulation, during: (day: number) => void): void {
  const t0 = performance.now();
  const day = s.open();
  during(day);
  s.close(day, t0);
}

/** The core claim: every invariant the auditor checks holds, with the numbers to prove it. */
export function expectInvariants(s: RunSummary): void {
  const inv = s.invariants;
  if (!inv.passed) console.error(JSON.stringify(inv.sampleViolations, null, 2));
  expect(inv.activeBreaches).toBe(0);
  expect(inv.unsuitableTrades).toBe(0);
  expect(inv.doubleFills).toBe(0);
  expect(inv.ledgerMismatches).toBe(0);
  expect(inv.negativeCash).toBe(0);
  expect(inv.shortPositions).toBe(0);
  expect(inv.fillsWithoutApproval).toBe(0);
  expect(inv.liquidityBreaches).toBe(0);
  expect(inv.settlementFailures).toBe(0);
  expect(inv.passed).toBe(true);
  expect(inv.checks.clientDaysAudited).toBe(s.config.clients * s.period.tradingDays);
}
