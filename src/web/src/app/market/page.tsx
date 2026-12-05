"use client";

import { useSuspenseQuery } from "@tanstack/react-query";
import { useState } from "react";
import type { MarketView } from "@contracts/api";
import { Loading, PageHeader, Panel, Swatch, Th } from "@/components/bits";
import { DataBoundary } from "@/components/data-boundary";
import { PriceChart } from "@/components/lazy-charts";
import { SERIES } from "@/components/palette";
import { Badge } from "@/components/ui/badge";
import { label, queries } from "@/lib/api";
import { cn } from "cn";

/** The chart compares at most this many products, one colour slot each. */
const SLOTS = 4;

/** Market: price indexes for chosen products and the full product list. */
export default function MarketPage() {
  return (
    <div className="space-y-6">
      <PageHeader title="Simulated market">
        A regime-switching factor model with fat-tailed shocks, crashes and trading halts. Prices are indexed to 100 on the first day.
      </PageHeader>
      <DataBoundary fallback={<Loading rows={3} />}>
        <Market />
      </DataBoundary>
    </div>
  );
}

/** One product from each of SLOTS asset classes, spread across the shelf (which runs from low to high risk). */
function defaultSlots(assets: MarketView["assets"]): Array<string | null> {
  const firstOfClass: string[] = [];
  const seen = new Set<string>();
  for (const a of assets) {
    if (!seen.has(a.assetClass)) firstOfClass.push(a.id);
    seen.add(a.assetClass);
  }
  const count = Math.min(SLOTS, firstOfClass.length);
  const step = count > 1 ? (firstOfClass.length - 1) / (count - 1) : 0;
  return Array.from({ length: SLOTS }, (_, i) => (i < count ? firstOfClass[Math.round(i * step)]! : null));
}

function Market() {
  const { data } = useSuspenseQuery(queries.market());
  // Each selected product keeps its colour slot until it is removed: colour follows the product.
  const [slots, setSlots] = useState(() => defaultSlots(data.assets));
  const full = slots.every(Boolean);

  const toggle = (id: string) =>
    setSlots((current) => {
      const at = current.indexOf(id);
      if (at >= 0) return current.map((s, i) => (i === at ? null : s));
      const free = current.indexOf(null);
      return free < 0 ? current : current.map((s, i) => (i === free ? id : s));
    });

  const haltDays = new Map<string, number>();
  for (const h of data.halts) haltDays.set(h.assetId, (haltDays.get(h.assetId) ?? 0) + h.duration);

  const series = slots.flatMap((id, slot) => (id ? [{ id, color: SERIES[slot]!, values: data.index[id] ?? [] }] : []));

  return (
    <div className="space-y-6" data-loaded>
      <Panel title="Price index" description={`Compare up to ${SLOTS} products. Choose them in the product list below.`}>
        <PriceChart dates={data.dates} regime={data.regime} series={series} />
      </Panel>
      <Panel title="Product list" description={full ? `${SLOTS} products are on the chart. Remove one to add another.` : "Select a product to add it to the chart, select it again to remove it."}>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b">
                <Th>Product</Th>
                <Th>Class</Th>
                <Th className="text-right">Risk</Th>
                <Th className="pl-4">Tags</Th>
                <Th className="text-right">Last index</Th>
                <Th className="text-right">Halt days</Th>
              </tr>
            </thead>
            <tbody>
              {data.assets.map((a) => {
                const slot = slots.indexOf(a.id);
                const selected = slot >= 0;
                return (
                  <tr key={a.id} className={cn("border-b border-border/50", selected && "bg-muted/50")}>
                    <td className="py-1">
                      <button
                        type="button"
                        aria-pressed={selected}
                        disabled={!selected && full}
                        onClick={() => toggle(a.id)}
                        className="flex min-h-11 items-center gap-2 rounded-sm px-2 sm:min-h-9 text-left hover:bg-muted/40 disabled:cursor-not-allowed disabled:opacity-60"
                      >
                        {selected ? <Swatch color={SERIES[slot]!} /> : <span aria-hidden className="inline-block h-2 w-3 rounded-sm outline outline-1 outline-[#444]" />}
                        <span className="num font-medium">{a.id}</span>
                        <span className="text-muted-foreground">{a.name}</span>
                      </button>
                    </td>
                    <td className="px-2 text-xs">{label(a.assetClass)}</td>
                    <td className="num px-2 text-right">{a.riskRating}</td>
                    <td className="pl-4">
                      {a.tags.map((t) => (
                        <Badge key={t} variant="outline" className="mr-1 h-4 px-1.5 text-[10px]">
                          {t}
                        </Badge>
                      ))}
                    </td>
                    <td className="num px-2 text-right">{(data.index[a.id]?.at(-1) ?? 100).toFixed(1)}</td>
                    <td className="num px-2 text-right">{haltDays.get(a.id) ?? 0}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </Panel>
    </div>
  );
}
