"use client";

// Loaded lazily by the clients page: the tabs, charts and tables below are not part of its first view.

import { useSuspenseQuery } from "@tanstack/react-query";
import { Field, Panel, Status, Th } from "@/components/bits";
import { DecisionList } from "@/components/decisions";
import { AllocationChart, DrawdownChart, PerformanceChart } from "@/components/lazy-charts";
import { Badge } from "@/components/ui/badge";
import { Progress } from "@/components/ui/progress";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { label, pct, price, queries, shares, usd } from "@/lib/api";

/** One account in full: profile and key figures, then tabs for performance, holdings and mandate, and activity. */
export function ClientDetailPanel({ id }: { id: string }) {
  const { data: d } = useSuspenseQuery(queries.client(id));
  const r = d.row;
  const p = d.profile;

  return (
    <div className="space-y-4">
      <Panel
        title={`${r.label} (${r.id})`}
        description={`${label(p.accountType)} account, age ${p.age}, ${p.horizonYears}-year horizon, risk ${p.riskScore} of 5, ${p.sophisticated ? "sophisticated" : "retail"} investor`}
        action={p.kycValid ? <Status kind="good">KYC valid</Status> : <Status kind="warning">KYC expired, buying frozen</Status>}
      >
        <div className="grid grid-cols-2 gap-3 text-sm md:grid-cols-4">
          <Field label="Value" value={usd(r.endNavCents)} />
          <Field label="Time-weighted return" value={pct(r.totalReturn, 2)} />
          <Field label="Policy benchmark" value={pct(r.benchmarkReturn, 2)} />
          <Field label="Sharpe ratio" value={r.sharpe.toFixed(2)} />
          <Field label="Max drawdown" value={`${pct(r.maxDrawdown)} of ${pct(r.drawdownTolerance, 0)} allowed`} />
          <Field label="Trades, rebalances" value={`${r.trades}, ${r.rebalances}`} />
          <Field label="Trading costs" value={usd(r.feesCents)} />
          <Field label="Passive episodes" value={r.passiveEpisodes} />
        </div>
      </Panel>

      <Tabs defaultValue="performance">
        <TabsList className="h-auto! flex-wrap">
          <TabsTrigger className="min-h-11 px-3 sm:min-h-8" value="performance">Performance</TabsTrigger>
          <TabsTrigger className="min-h-11 px-3 sm:min-h-8" value="holdings">Holdings and mandate</TabsTrigger>
          <TabsTrigger className="min-h-11 px-3 sm:min-h-8" value="activity">Activity</TabsTrigger>
        </TabsList>

        <TabsContent value="performance" className="space-y-4">
          <Panel title="Cumulative return" description="Time-weighted, so deposits and withdrawals do not count as performance. Dashed: the client's fixed policy mix.">
            <PerformanceChart dates={d.series.dates} twr={d.series.twr} benchmark={d.series.benchmark} />
          </Panel>
          <Panel title="Drawdown" description="Fall from the previous peak. The portfolio de-risks as this nears the client's tolerance.">
            <DrawdownChart dates={d.series.dates} drawdown={d.series.drawdown} tolerance={r.drawdownTolerance} />
          </Panel>
          <Panel title="Allocation by asset group" description="Share of the account's value, sampled weekly.">
            <AllocationChart rows={d.allocation} />
          </Panel>
        </TabsContent>

        <TabsContent value="holdings" className="space-y-4">
          <Panel
            title={`Mandate, version ${d.mandate.version}`}
            description={`In force from day ${d.mandate.effectiveDay}. Highest product risk ${d.mandate.maxAssetRisk}, volatility cap ${pct(d.mandate.volCap)}, cash floor ${pct(d.mandate.minCash)}.`}
          >
            <div className="grid gap-2 text-sm md:grid-cols-4">
              {Object.entries(d.mandate.groupCaps).map(([group, cap]) => (
                <Field key={group} label={`${label(group)} cap`} value={pct(cap, 0)} />
              ))}
            </div>
            {d.mandateHistory.length > 1 ? (
              <ul className="mt-3 space-y-0.5 text-xs text-muted-foreground">
                {d.mandateHistory.map((h) => (
                  <li key={h.version} className="num">
                    v{h.version}, {h.date}: {h.reason}
                  </li>
                ))}
              </ul>
            ) : null}
          </Panel>
          <Panel title="Holdings against limits" description="Each product's share of the account against its cap in the mandate.">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b">
                  <Th>Product</Th>
                  <Th className="text-right">Shares</Th>
                  <Th className="text-right">Value</Th>
                  <Th className="w-56">Weight of cap</Th>
                </tr>
              </thead>
              <tbody>
                {d.holdings.map((h) => (
                  <tr key={h.assetId} className="border-b border-border/50">
                    <td className="px-2 py-1.5">
                      <div className="font-medium">{h.assetId}</div>
                      <div className="text-[11px] text-muted-foreground">{h.name}</div>
                    </td>
                    <td className="num px-2 text-right">{shares(h.qtyMilli)}</td>
                    <td className="num px-2 text-right">{usd(h.valueCents)}</td>
                    <td className="px-2">
                      <div className="flex items-center gap-2">
                        <Progress value={h.limit > 0 ? Math.min(100, (h.weight / h.limit) * 100) : 100} className="h-1.5 flex-1" aria-label={`${h.assetId} is ${pct(h.weight)} of a ${pct(h.limit, 0)} cap`} />
                        <span className="num w-24 text-right text-xs">
                          {pct(h.weight)} / {pct(h.limit, 0)}
                        </span>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {d.holdings.length === 0 ? <p className="py-3 text-sm text-muted-foreground">All in cash.</p> : null}
          </Panel>
          <Panel title="Products this client may not buy" description="Excluded by the suitability rules for the client's current profile.">
            <ul className="space-y-1 text-sm">
              {Object.entries(d.mandate.ineligible).map(([asset, why]) => (
                <li key={asset}>
                  <span className="num font-medium">{asset}</span> <span className="text-muted-foreground">({why})</span>
                </li>
              ))}
              {Object.keys(d.mandate.ineligible).length === 0 ? <li className="text-muted-foreground">None.</li> : null}
            </ul>
          </Panel>
        </TabsContent>

        <TabsContent value="activity" className="space-y-4">
          <Panel title="Life and mandate events">
            <ul className="space-y-1 text-sm">
              {d.events.map((e, i) => (
                <li key={i}>
                  <span className="num text-xs text-muted-foreground">{e.date}</span>{" "}
                  <Badge variant="secondary" className="mx-1">
                    {label(e.kind)}
                  </Badge>{" "}
                  {e.detail}
                </li>
              ))}
              {d.events.length === 0 ? <li className="text-muted-foreground">No events.</li> : null}
            </ul>
          </Panel>
          <Panel title="Orders stopped or resized" description="Pre-trade compliance decisions other than a clean approval, newest first.">
            <DecisionList rows={d.decisions} empty="None. Every order for this account passed unchanged." />
          </Panel>
          <Panel title={`Trades (latest ${d.trades.length}, newest first)`}>
            <div className="max-h-96 overflow-auto">
              <table className="w-full text-sm">
                <thead className="sticky top-0 bg-card">
                  <tr className="border-b">
                    <Th>Date</Th>
                    <Th>Side</Th>
                    <Th>Product</Th>
                    <Th className="text-right">Shares</Th>
                    <Th className="text-right">Price</Th>
                    <Th className="text-right">Amount</Th>
                    <Th>Reason</Th>
                  </tr>
                </thead>
                <tbody>
                  {d.trades.map((t) => (
                    <tr key={t.orderId} className="border-b border-border/50">
                      <td className="num px-2 py-1 text-xs">{t.date}</td>
                      <td className="px-2">{t.side}</td>
                      <td className="num px-2">{t.assetId}</td>
                      <td className="num px-2 text-right">{shares(t.qtyMilli)}</td>
                      <td className="num px-2 text-right">{price(t.priceCents)}</td>
                      <td className="num px-2 text-right">{usd(t.grossCents)}</td>
                      <td className="px-2 text-xs text-muted-foreground">{label(t.intent)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Panel>
        </TabsContent>
      </Tabs>
    </div>
  );
}
