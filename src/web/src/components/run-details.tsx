import type { RunSummary } from "@contracts/api";
import { num, pct, usd } from "@/lib/api";
import { Panel, Row } from "./bits";

/**
 * The run's supporting figures: the book's cash flows, the simulated market and
 * the engine's speed. They sit below the fold on the overview, so this module
 * loads after the first view.
 */
export function RunDetails({ s }: { s: RunSummary }) {
  return (
    <div className="grid items-start gap-4 lg:grid-cols-3">
      <Panel title="Book">
        <dl className="grid grid-cols-2 gap-y-1.5 text-sm">
          <Row label="Deposits" value={usd(s.aum.contributionsCents)} />
          <Row label="Withdrawals paid" value={usd(s.aum.withdrawalsPaidCents)} />
          <Row label="Withdrawals deferred" value={usd(s.aum.withdrawalsDeferredCents)} />
          <Row label="Trading costs" value={usd(s.aum.feesCents)} />
          <Row label="Median yearly turnover" value={pct(s.performance.annualTurnoverMedian, 0)} />
          <Row label="Fills" value={num(s.execution.fills)} />
        </dl>
      </Panel>
      <Panel title="Market">
        <dl className="grid grid-cols-2 gap-y-1.5 text-sm">
          <Row label="Products" value={s.market.assets} />
          <Row label="Cash yield" value={pct(s.market.cashYield, 2)} />
          <Row label="Calm / stressed / crisis days" value={`${s.market.regimeDays.CALM} / ${s.market.regimeDays.STRESSED} / ${s.market.regimeDays.CRISIS}`} />
        </dl>
        <ul className="mt-3 space-y-1 text-xs text-muted-foreground">
          {s.market.shocks.map((x, i) => (
            <li key={i} className="num">
              {x.date}: {x.label}
            </li>
          ))}
        </ul>
      </Panel>
      <Panel title="Engine latency">
        <dl className="grid grid-cols-2 gap-y-1.5 text-sm">
          <Row label="Day p50 / p95 / p99" value={`${s.timing.perDayMs.p50.toFixed(1)} / ${s.timing.perDayMs.p95.toFixed(1)} / ${s.timing.perDayMs.p99.toFixed(1)} ms`} />
          <Row label="Optimizer p50 / p99" value={`${s.pm.optimizerMs.p50.toFixed(2)} / ${s.pm.optimizerMs.p99.toFixed(2)} ms`} />
          <Row label="Rebalances" value={num(s.pm.rebalances)} />
        </dl>
      </Panel>
    </div>
  );
}
