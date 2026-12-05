/**
 * The plain-text run report for the terminal: a verdict line, then invariants, compliance, performance
 * and timing.
 */

import type { ClientRow, RunSummary } from "../contracts/api";
import { fmtCents, fmtPct } from "../engine/core/money";

const pct = (x: number, digits = 2) => fmtPct(x, digits);

/**
 * The run report printed after `make run` or `bun run sim`: invariants, compliance, performance and timing.
 * Colours only when writing to a terminal.
 */
export function renderSummary(s: RunSummary, rows: ClientRow[], color = process.stdout.isTTY ?? false): string {
  const green = (t: string) => (color ? `\x1b[32m${t}\x1b[0m` : t);
  const red = (t: string) => (color ? `\x1b[31m${t}\x1b[0m` : t);
  const bold = (t: string) => (color ? `\x1b[1m${t}\x1b[0m` : t);
  const inv = s.invariants;
  const ok = (n: number) => (n === 0 ? green("0 ✓") : red(`${n} ✗`));
  const lines: string[] = [];
  lines.push(bold(`\n══ Autonomous Portfolio Management — run ${s.runId} ══`));
  lines.push(`Data: ${s.config.dataSource} | ${s.config.clients} clients | ${s.period.tradingDays} trading days (${s.period.start} → ${s.period.end}) | stress ${s.config.stress}${s.config.adversarial ? " | ADVERSARIAL" : ""}`);
  lines.push(`Market: ${s.market.assets} assets, cash yield ${pct(s.market.cashYield)}, regimes CALM ${s.market.regimeDays.CALM}d / STRESSED ${s.market.regimeDays.STRESSED}d / CRISIS ${s.market.regimeDays.CRISIS}d, ${s.market.shocks.length} shocks`);
  lines.push("");
  lines.push(bold("Invariants (independent auditor)"));
  lines.push(`  active compliance breaches ${ok(inv.activeBreaches)}   unsuitable trades ${ok(inv.unsuitableTrades)}   double fills ${ok(inv.doubleFills)}`);
  lines.push(`  ledger mismatches ${ok(inv.ledgerMismatches)}   negative cash ${ok(inv.negativeCash)}   short positions ${ok(inv.shortPositions)}   unapproved fills ${ok(inv.fillsWithoutApproval)}   settlement failures ${ok(inv.settlementFailures)}`);
  lines.push(`  audited: ${inv.checks.fillsAudited} fills, ${inv.checks.buysAudited} buys, ${inv.checks.clientDaysAudited} client-days → ${inv.passed ? green("PASS") : red("FAIL")}`);
  lines.push(`  passive (market-driven) episodes: ${s.passive.episodes} ${JSON.stringify(s.passive.byKind)}; median cure ${s.passive.medianDaysToCure}d, max ${s.passive.maxDaysToCure}d, halt-blocked ${s.passive.haltBlocked}, open at end ${s.passive.openAtEnd}`);
  lines.push("");
  lines.push(bold("Compliance gate"));
  lines.push(`  ${s.compliance.decisions} decisions: ${s.compliance.approved} approved, ${s.compliance.resized} resized, ${s.compliance.rejected} rejected; vol-tier fallbacks ${s.compliance.volTierFallbacks}`);
  lines.push(`  reasons: ${Object.entries(s.compliance.byReason).sort((x, y) => y[1] - x[1]).map(([k, v]) => `${k}=${v}`).join(", ") || "none"}`);
  if (s.adversary) {
    lines.push(bold("Adversary"));
    lines.push(`  ${s.adversary.attempts} attacks across ${Object.keys(s.adversary.byAttack).length} vectors; hostile orders resized-to-compliant & filled: ${s.adversary.resizedAndFilled}`);
    lines.push(`  execution-layer rejections: ${JSON.stringify(s.adversary.executionRejections)}`);
  }
  lines.push("");
  lines.push(bold("Book"));
  lines.push(`  AUM ${fmtCents(s.aum.startCents)} → ${fmtCents(s.aum.endCents)} | contributions ${fmtCents(s.aum.contributionsCents)} | withdrawals paid ${fmtCents(s.aum.withdrawalsPaidCents)} (deferred ${fmtCents(s.aum.withdrawalsDeferredCents)}) | costs ${fmtCents(s.aum.feesCents)}`);
  lines.push(`  median CAGR ${pct(s.performance.medianCagr)} | vol ${pct(s.performance.medianVol)} | Sharpe ${s.performance.medianSharpe.toFixed(2)} | maxDD ${pct(s.performance.medianMaxDrawdown)} (worst ${pct(s.performance.worstMaxDrawdown)}) | excess vs policy ${pct(s.performance.medianExcessVsBenchmark)}`);
  lines.push(`  clients within drawdown tolerance ${pct(s.performance.pctClientsWithinDrawdownTolerance, 0)} | median annual turnover ${pct(s.performance.annualTurnoverMedian, 0)} | ${s.pm.rebalances} rebalances, ${s.execution.fills} fills`);
  lines.push("");
  lines.push(bold("Performance"));
  lines.push(`  total ${(s.timing.totalMs / 1000).toFixed(2)}s | per-day p50 ${s.timing.perDayMs.p50.toFixed(2)}ms p95 ${s.timing.perDayMs.p95.toFixed(2)}ms p99 ${s.timing.perDayMs.p99.toFixed(2)}ms | optimizer p50 ${s.pm.optimizerMs.p50.toFixed(2)}ms p99 ${s.pm.optimizerMs.p99.toFixed(2)}ms | ${Math.round(s.timing.clientDaysPerSec).toLocaleString()} client-days/s`);
  lines.push("");
  lines.push(bold("Clients (first 12 by id)"));
  lines.push("  id    label                         risk  start NAV        end NAV          TWR      vol     maxDD   rej  flags");
  for (const c of rows.slice(0, 12)) {
    lines.push(
      `  ${c.id.padEnd(5)} ${c.label.slice(0, 29).padEnd(29)} ${`${c.riskStart}→${c.riskEnd}`.padEnd(5)} ${fmtCents(c.startNavCents).padStart(15)}  ${fmtCents(c.endNavCents).padStart(15)}  ${pct(c.totalReturn, 1).padStart(7)}  ${pct(c.vol, 1).padStart(6)}  ${pct(c.maxDrawdown, 1).padStart(6)}  ${String(c.rejectedOrders).padStart(3)}  ${c.flags.join(", ")}`,
    );
  }
  return lines.join("\n");
}
