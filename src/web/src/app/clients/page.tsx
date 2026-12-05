"use client";

import { useSuspenseQuery } from "@tanstack/react-query";
import { lazy, useDeferredValue, useState } from "react";
import type { ClientRow } from "@contracts/api";
import { Loading, PageHeader, Panel, SortTh } from "@/components/bits";
import { DataBoundary } from "@/components/data-boundary";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { label, pct, queries, queryClient, usd } from "@/lib/api";
import { cn } from "cn";

// The detail panel sits under the table, so its code loads after the first view.
const loadDetail = () => import("@/components/client-detail");
const ClientDetailPanel = lazy(() => loadDetail().then((m) => ({ default: m.ClientDetailPanel })));

/** Pointing at an account starts loading its detail (code and data) before the click. */
function warm(id: string) {
  void loadDetail();
  void queryClient.prefetchQuery(queries.client(id));
}

type SortKey = "id" | "riskEnd" | "endNavCents" | "totalReturn" | "vol" | "maxDrawdown" | "rejectedOrders";

/** Hides a column on phones, where the table has room for four; the detail panel still shows the value. */
const WIDE_ONLY = "hidden sm:table-cell";

const COLUMNS: Array<{ key: SortKey; label: string; numeric?: boolean; wideOnly?: boolean }> = [
  { key: "id", label: "Account" },
  { key: "riskEnd", label: "Risk", wideOnly: true },
  { key: "endNavCents", label: "Value", numeric: true },
  { key: "totalReturn", label: "Return", numeric: true },
  { key: "vol", label: "Vol", numeric: true, wideOnly: true },
  { key: "maxDrawdown", label: "Max drawdown", numeric: true },
  { key: "rejectedOrders", label: "Stopped", numeric: true, wideOnly: true },
];

/** Clients: a sortable, filterable list of accounts beside the selected account's detail. */
export default function ClientsPage() {
  return (
    <div className="space-y-6">
      <PageHeader title="Client accounts">Each account's mandate, holdings, trades and compliance history.</PageHeader>
      <DataBoundary fallback={<Loading rows={6} />}>
        <Clients />
      </DataBoundary>
    </div>
  );
}

function compare(a: ClientRow, b: ClientRow, key: SortKey): number {
  const x = a[key];
  const y = b[key];
  if (x === y) return 0;
  return x > y ? 1 : -1;
}

function Clients() {
  const { data: clients } = useSuspenseQuery(queries.clients());
  const [selected, setSelected] = useState(clients[0]?.id ?? null);
  const [sort, setSort] = useState<{ key: SortKey; ascending: boolean }>({ key: "id", ascending: true });
  const [filter, setFilter] = useState("");
  // Typing stays responsive: the table re-filters at a lower priority than the input.
  const query = useDeferredValue(filter.trim().toLowerCase());

  const rows = clients
    .filter((c) => !query || `${c.id} ${c.label} ${c.flags.join(" ")}`.toLowerCase().includes(query))
    .sort((a, b) => compare(a, b, sort.key) * (sort.ascending ? 1 : -1));

  // Below the xl breakpoint the detail sits under the 50-row list, so choosing an account scrolls to it.
  const select = (id: string) => {
    setSelected(id);
    if (window.matchMedia("(max-width: 1279px)").matches) document.getElementById("client-detail")?.scrollIntoView({ block: "start" });
  };

  const sortBy = (key: SortKey) =>
    // A new column starts with the most interesting end first: ids ascending, numbers descending.
    setSort((s) => (s.key === key ? { key, ascending: !s.ascending } : { key, ascending: key === "id" }));

  return (
    <div className="grid gap-4 xl:grid-cols-[minmax(0,6fr)_minmax(0,5fr)]" data-loaded>
      <Panel
        title={`Accounts (${rows.length})`}
        description="Select an account to see its detail."
        action={
          <label className="flex items-center gap-2 text-xs text-muted-foreground">
            Filter
            <Input placeholder="Name or flag" value={filter} onChange={(e) => setFilter(e.target.value)} className="h-11 w-44 text-foreground sm:h-8" />
          </label>
        }
      >
        {/* Wide screens: the list scrolls on its own beside the detail. Phones: it is part of the page. */}
        <div className="overflow-x-auto xl:max-h-[78vh] xl:overflow-y-auto">
          <table className="w-full text-sm">
            <thead className="bg-card xl:sticky xl:top-0 xl:z-10">
              <tr className="border-b">
                {COLUMNS.map((c) => (
                  <SortTh key={c.key} className={cn(c.numeric && "text-right", c.wideOnly && WIDE_ONLY)} active={sort.key === c.key} ascending={sort.ascending} onSort={() => sortBy(c.key)}>
                    {c.label}
                  </SortTh>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id} onClick={() => select(r.id)} onPointerEnter={() => warm(r.id)} className={cn("cursor-pointer border-b border-border/50 hover:bg-muted/40", selected === r.id && "bg-muted/70 shadow-[inset_3px_0_0_var(--ledger-blue)]")}>
                  <td className="px-2 py-1.5">
                    <button type="button" aria-pressed={selected === r.id} onClick={(e) => {
                        e.stopPropagation();
                        select(r.id);
                      }} onFocus={() => warm(r.id)} className="min-h-11 rounded-sm text-left font-medium sm:min-h-0">
                      {r.label}
                    </button>
                    <div className="flex flex-wrap gap-1 pt-0.5">
                      <span className="num text-[11px] text-muted-foreground">
                        {r.id}, {label(r.accountType)}, age {r.age}
                      </span>
                      {r.flags.map((f) => (
                        <Badge key={f} variant="outline" className="h-4 px-1.5 text-[10px]">
                          {f}
                        </Badge>
                      ))}
                    </div>
                  </td>
                  <td className={cn("num px-2", WIDE_ONLY)}>{r.riskStart === r.riskEnd ? r.riskEnd : `${r.riskStart}→${r.riskEnd}`}</td>
                  <td className="num px-2 text-right">{usd(r.endNavCents, true)}</td>
                  <td className="num px-2 text-right">{pct(r.totalReturn)}</td>
                  <td className={cn("num px-2 text-right", WIDE_ONLY)}>{pct(r.vol)}</td>
                  <td className={cn("num px-2 text-right", r.maxDrawdown > r.drawdownTolerance && "text-[var(--caution-ink)]")}>{pct(r.maxDrawdown)}</td>
                  <td className={cn("num px-2 text-right", WIDE_ONLY)}>{r.rejectedOrders}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {rows.length === 0 ? <p className="py-4 text-sm text-muted-foreground">No account matches “{filter}”.</p> : null}
        </div>
      </Panel>
      {selected ? (
        <div id="client-detail" className="scroll-mt-4">
          <DataBoundary fallback={<Loading rows={4} />}>
            <ClientDetailPanel id={selected} />
          </DataBoundary>
        </div>
      ) : null}
    </div>
  );
}
