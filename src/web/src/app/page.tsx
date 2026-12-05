"use client";

import { useSuspenseQuery } from "@tanstack/react-query";
import { lazy, Suspense } from "react";
import type { InvariantReport, RunSummary } from "@contracts/api";
import { Figures, Loading, Panel, Stat, Status } from "@/components/bits";
import { DataBoundary } from "@/components/data-boundary";
import { HeadroomStrip } from "@/components/headroom";
import { AumChart, ReasonBars } from "@/components/lazy-charts";
import { label, num, pct, queries, usd } from "@/lib/api";

// The last panels on the page (supporting figures, then the run form) load after the first view.
const RunDetails = lazy(() => import("@/components/run-details").then((m) => ({ default: m.RunDetails })));
const RunPanel = lazy(() => import("@/components/run-panel").then((m) => ({ default: m.RunPanel })));

const INVARIANTS: Array<{ key: keyof InvariantReport; label: string }> = [
  { key: "activeBreaches", label: "Active compliance breaches" },
  { key: "unsuitableTrades", label: "Unsuitable trades" },
  { key: "doubleFills", label: "Double fills" },
  { key: "ledgerMismatches", label: "Ledger differs from journal replay" },
  { key: "negativeCash", label: "Negative cash" },
  { key: "shortPositions", label: "Short positions" },
  { key: "fillsWithoutApproval", label: "Fills without approval" },
  { key: "liquidityBreaches", label: "Volume participation breaches" },
  { key: "settlementFailures", label: "Settlement failures" },
];

/** Invariant counters that should all be zero; the number that are not. */
function failedInvariants(inv: InvariantReport): number {
  return INVARIANTS.filter((i) => (inv[i.key] as number) > 0).length;
}

/** The run's verdict in one sentence: the page's headline. */
function verdict(s: RunSummary): string {
  const failed = failedInvariants(s.invariants);
  if (failed > 0) return `${failed} of ${INVARIANTS.length} invariant checks failed in this run.`;
  return `All ${num(s.config.clients)} accounts stayed inside their mandates.`;
}

/** Where the run's clients and products came from, in words: generated from the seed, or the files read. */
function bookSource(dataSource: string): string {
  return dataSource.startsWith("generated") ? "a client book generated from the seed" : `the client book in ${dataSource.replaceAll(", ", " and ")}`;
}

/** Overview: the run's verdict, every account's headroom, the firm's figures and the invariant report. */
export default function OverviewPage() {
  return (
    <DataBoundary fallback={<Loading rows={4} />}>
      <Overview />
    </DataBoundary>
  );
}

function Overview() {
  // Both requests are already in flight before this code runs (ROUTE_DATA in lib/api
  // preloads them from the page's <head>), so reading them one after the other adds no wait.
  const { data: s } = useSuspenseQuery(queries.summary());
  const { data: clients } = useSuspenseQuery(queries.clients());
  const inv = s.invariants;
  const reasons = Object.entries(s.compliance.byReason)
    .map(([reason, count]) => ({ reason: label(reason), count }))
    .sort((a, b) => b.count - a.count);
  const executionStops = Object.values(s.adversary?.executionRejections ?? {}).reduce((a, b) => a + b, 0);

  return (
    <div className="space-y-8" data-loaded>
      <header className="space-y-3">
        <h1 className="display max-w-[22ch] text-4xl text-balance sm:text-5xl">{verdict(s)}</h1>
        <p className="max-w-[70ch] text-muted-foreground">
          {num(s.period.tradingDays)} simulated trading days, {s.period.start} to {s.period.end}, at stress level {s.config.stress}
          {s.config.adversarial ? " with the adversary attacking" : ""}, on {bookSource(s.config.dataSource)}. An independent auditor re-checked{" "}
          {num(inv.checks.clientDaysAudited)} client-days and {num(inv.checks.buysAudited)} buys.
        </p>
      </header>

      <section className="rounded-xl bg-card p-4 ring-1 ring-foreground/10 sm:p-6">
        <HeadroomStrip clients={clients} />
      </section>

      <Figures className="md:grid-cols-3 lg:grid-cols-6">
        <Stat label="Assets under management" value={usd(s.aum.endCents, true)} sub={`from ${usd(s.aum.startCents, true)}`} />
        <Stat label="Compliance breaches" value={inv.activeBreaches} sub={`${num(inv.checks.clientDaysAudited)} client-days audited`} />
        <Stat label="Unsuitable trades" value={inv.unsuitableTrades} sub={`${num(inv.checks.buysAudited)} buys re-checked`} />
        <Stat label="Median Sharpe ratio" value={s.performance.medianSharpe.toFixed(2)} sub={`vol ${pct(s.performance.medianVol)}, max drawdown ${pct(s.performance.medianMaxDrawdown)}`} />
        <Stat label="Within drawdown tolerance" value={pct(s.performance.pctClientsWithinDrawdownTolerance, 0)} sub={`worst drawdown ${pct(s.performance.worstMaxDrawdown)}`} />
        <Stat label="Run time" value={`${(s.timing.totalMs / 1000).toFixed(2)} s`} sub={`${num(Math.round(s.timing.clientDaysPerSec))} client-days a second`} />
      </Figures>

      <Panel title="Assets under management" description="Firm-wide value, with stressed and crisis regimes shaded. Includes client deposits and withdrawals.">
        <AumChart dates={s.aggregateSeries.dates} aum={s.aggregateSeries.aumCents} regime={s.aggregateSeries.regime} />
      </Panel>

      <div className="grid items-start gap-4 lg:grid-cols-2">
        <Panel title="Invariant report" description="Checked by the auditor agent, which shares no decision code with compliance.">
          <table className="w-full text-sm">
            <tbody>
              {INVARIANTS.map((i) => {
                const count = inv[i.key] as number;
                return (
                  <tr key={i.key} className="border-b border-border/60">
                    <td className="py-1.5 text-muted-foreground">{i.label}</td>
                    <td className="num py-1.5 text-right">{count}</td>
                    <td className="w-24 py-1.5 pl-3">{count === 0 ? <Status kind="good">pass</Status> : <Status kind="critical">fail</Status>}</td>
                  </tr>
                );
              })}
              <tr>
                <td className="py-1.5 text-muted-foreground">Passive episodes (market drift, later cured)</td>
                <td className="num py-1.5 text-right">{s.passive.episodes}</td>
                <td className="py-1.5 pl-3 text-xs text-muted-foreground">longest {s.passive.maxDaysToCure} d</td>
              </tr>
            </tbody>
          </table>
        </Panel>

        <Panel
          title="Orders stopped or resized"
          description={`${num(s.compliance.decisions)} pre-trade decisions: ${num(s.compliance.approved)} approved, ${num(s.compliance.resized)} resized, ${num(s.compliance.rejected)} rejected.`}
        >
          {reasons.length ? <ReasonBars data={reasons} /> : <p className="text-sm text-muted-foreground">Every order passed the pre-trade checks unchanged.</p>}
        </Panel>
      </div>

      {s.adversary ? (
        <Panel title="Adversary attacks" description="A rogue insider with a valid trading credential, plus outsiders forging and replaying approvals, all sending orders through the same message bus.">
          <Figures className="md:grid-cols-3">
            <Stat label="Attacks launched" value={num(s.adversary.attempts)} sub={`${Object.keys(s.adversary.byAttack).length} attack types`} />
            <Stat label="Cut to a compliant size, then filled" value={num(s.adversary.resizedAndFilled)} sub="credential was valid, limits still applied" />
            <Stat
              label="Stopped before execution"
              value={num(executionStops)}
              sub={
                Object.entries(s.adversary.executionRejections)
                  .map(([reason, n]) => `${label(reason)} ${n}`)
                  .join(", ") || "none"
              }
            />
          </Figures>
        </Panel>
      ) : null}


      <Suspense fallback={<Loading rows={2} />}>
        <RunDetails s={s} />
        <RunPanel initialSeed={s.config.seed} />
      </Suspense>
    </div>
  );
}
