"use client";

/** The compliance decision table, shared by the compliance page and the client detail's activity tab. */

import type { DecisionRow } from "@contracts/api";
import { label, num } from "@/lib/api";
import { Status, Th } from "./bits";

const OUTCOME = {
  APPROVED: <Status kind="good">approved</Status>,
  RESIZED: <Status kind="warning">resized</Status>,
  REJECTED: <Status kind="critical">rejected</Status>,
} as const;

/** Pre-trade compliance decisions, shown in the order given (the API sends newest first). */
export function DecisionList({ rows, showClient = false, empty }: { rows: DecisionRow[]; showClient?: boolean; empty: string }) {
  if (rows.length === 0) return <p className="text-sm text-muted-foreground">{empty}</p>;
  return (
    <div className="max-h-[28rem] overflow-auto">
      <table className="w-full text-sm">
        <thead className="sticky top-0 bg-card">
          <tr className="border-b">
            <Th>Date</Th>
            {showClient ? <Th>Account</Th> : null}
            <Th>Order</Th>
            <Th className="text-right">Requested → approved</Th>
            <Th>Outcome</Th>
            <Th>Reasons</Th>
          </tr>
        </thead>
        <tbody>
          {rows.map((d, i) => (
            // order ids are not unique when the adversary replays them
            <tr key={i} className="border-b border-border/50 align-top">
              <td className="num px-2 py-1.5 text-xs">{d.date}</td>
              {showClient ? <td className="num px-2 py-1.5 text-xs">{d.clientId}</td> : null}
              <td className="px-2 py-1.5 text-xs">
                <span className="num">
                  {d.side} {d.assetId}
                </span>
                <div className="text-muted-foreground">
                  {label(d.intent)}, sent by {d.source}
                </div>
              </td>
              <td className="num px-2 py-1.5 text-right text-xs">
                {Number.isFinite(d.requestedQty) ? num(d.requestedQty) : "n/a"} → {num(d.approvedQty)}
              </td>
              <td className="px-2 py-1.5">{OUTCOME[d.outcome]}</td>
              <td className="px-2 py-1.5 text-xs">
                {d.reasons.map(label).join(", ") || "none"}
                {d.detail ? <div className="text-muted-foreground">{d.detail}</div> : null}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
