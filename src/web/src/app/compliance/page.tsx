"use client";

import { useSuspenseQuery } from "@tanstack/react-query";
import { useState, useTransition } from "react";
import { Figures, Loading, PageHeader, Panel, Stat, Th } from "@/components/bits";
import { DataBoundary } from "@/components/data-boundary";
import { DecisionList } from "@/components/decisions";
import { DEFAULT_COMPLIANCE_FILTER, label, num, queries, type ComplianceFilter } from "@/lib/api";
import { cn } from "cn";

/** Compliance: decision counts, decisions by submitter, and the filterable decision log. */
export default function CompliancePage() {
  return (
    <div className="space-y-6">
      <PageHeader title="Pre-trade compliance">
        Every order from every source goes through the same gate: exact limit checks on a copy of the ledger, sells before buys, and each buy cut to the largest size that keeps every
        limit.
      </PageHeader>
      <DataBoundary fallback={<Loading rows={4} />}>
        <Compliance />
      </DataBoundary>
    </div>
  );
}

function Compliance() {
  const [filter, setFilter] = useState<ComplianceFilter>(DEFAULT_COMPLIANCE_FILTER);
  // Changing a filter keeps the current table on screen until the new rows arrive.
  const [pending, startTransition] = useTransition();
  const { data } = useSuspenseQuery(queries.compliance(filter));
  const s = data.stats;

  const select = (key: keyof ComplianceFilter, title: string, options: string[]) => (
    <label className="flex items-center gap-2 text-xs text-muted-foreground">
      {title}
      <select
        value={filter[key] ?? ""}
        onChange={(e) => startTransition(() => setFilter((f) => ({ ...f, [key]: e.target.value || undefined })))}
        className="h-11 rounded-md border bg-card px-2 text-sm text-foreground sm:h-8"
      >
        <option value="">all</option>
        {options.map((o) => (
          <option key={o} value={o}>
            {label(o)}
          </option>
        ))}
      </select>
    </label>
  );

  return (
    <div className="space-y-6" data-loaded>
      <Figures className="md:grid-cols-5">
        <Stat label="Decisions" value={num(s.decisions)} />
        <Stat label="Approved" value={num(s.approved)} />
        <Stat label="Resized" value={num(s.resized)} />
        <Stat label="Rejected" value={num(s.rejected)} />
        <Stat label="Volatility fallbacks" value={num(s.volTierFallbacks)} sub={`${s.mandatoryOverrides} mandatory overrides`} />
      </Figures>

      <Panel title="Decisions by source">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b">
              <Th>Source</Th>
              <Th className="text-right">Approved</Th>
              <Th className="text-right">Resized</Th>
              <Th className="text-right">Rejected</Th>
            </tr>
          </thead>
          <tbody>
            {Object.entries(s.bySource).map(([source, v]) => (
              <tr key={source} className="border-b border-border/50">
                <td className="px-2 py-1.5">{source}</td>
                <td className="num px-2 text-right">{num(v.approved)}</td>
                <td className="num px-2 text-right">{num(v.resized)}</td>
                <td className="num px-2 text-right">{num(v.rejected)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Panel>

      <Panel
        title={`Decision log (${num(data.total)} matching, newest first)`}
        action={
          <div className="flex flex-wrap gap-3">
            {select("outcome", "Outcome", ["REJECTED", "RESIZED", "APPROVED"])}
            {select("source", "Source", Object.keys(s.bySource))}
            {select("reason", "Reason", Object.keys(s.byReason))}
          </div>
        }
      >
        <div className={cn("transition-opacity", pending && "opacity-60")} aria-busy={pending}>
          <DecisionList rows={data.decisions} showClient empty="No decision matches these filters." />
        </div>
      </Panel>
    </div>
  );
}
