"use client";

import { AlertTriangle, CheckCircle2, XCircle } from "lucide-react";
import type { ReactNode } from "react";
import { Card, CardContent, CardDescription, CardHeader } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "cn";

/** The page's h1, set wide, with a one-line description of what the page shows. */
export function PageHeader({ title, children, aside }: { title: string; children?: ReactNode; aside?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-2">
      <div className="space-y-2">
        <h1 className="display text-3xl sm:text-4xl">{title}</h1>
        {children ? <p className="max-w-[65ch] text-sm text-muted-foreground">{children}</p> : null}
      </div>
      {aside}
    </div>
  );
}

/**
 * One figure in a statement row: a label, the value and an optional note.
 * Figures are not boxed; a rule on the left groups each one, as on a bank
 * statement. Lay several out with <Figures>.
 */
export function Stat({ label, value, sub }: { label: string; value: ReactNode; sub?: ReactNode }) {
  return (
    <div className="space-y-1 border-l-2 border-border py-0.5 pl-3">
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className="num text-xl font-semibold">{value}</div>
      {sub ? <div className="text-xs text-muted-foreground">{sub}</div> : null}
    </div>
  );
}

/** A responsive grid of <Stat> figures; pass column classes for wider screens. */
export function Figures({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn("grid grid-cols-2 gap-x-4 gap-y-5", className)}>{children}</div>;
}

const STATUS = {
  good: { Icon: CheckCircle2, color: "var(--status-good)" },
  warning: { Icon: AlertTriangle, color: "var(--status-warning)" },
  critical: { Icon: XCircle, color: "var(--status-critical)" },
};

/** A status is never colour alone: icon, colour and words together. */
export function Status({ kind, children }: { kind: keyof typeof STATUS; children: ReactNode }) {
  const { Icon, color } = STATUS[kind];
  return (
    <span className="inline-flex items-center gap-1.5 text-sm font-medium">
      <Icon className="size-4 shrink-0" style={{ color }} aria-hidden />
      <span>{children}</span>
    </span>
  );
}

/** A titled sheet holding one self-contained view: a chart, a table or a form. */
export function Panel({ title, description, children, action, className }: { title: string; description?: ReactNode; children: ReactNode; action?: ReactNode; className?: string }) {
  return (
    <Card className={className}>
      <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-4">
        <div className="space-y-1">
          <h2 data-slot="card-title" className="text-base leading-snug font-semibold">
            {title}
          </h2>
          {description ? <CardDescription className="text-xs">{description}</CardDescription> : null}
        </div>
        {action}
      </CardHeader>
      <CardContent>{children}</CardContent>
    </Card>
  );
}

/** Skeleton rows shown while a section's data loads; announced as busy to screen readers. */
export function Loading({ rows = 3 }: { rows?: number }) {
  return (
    <div className="space-y-3" aria-busy="true" aria-label="Loading">
      {Array.from({ length: rows }, (_, i) => (
        <Skeleton key={i} className="h-24 w-full" />
      ))}
    </div>
  );
}

/** What went wrong loading a section, how to fix it, and a retry button when one is given. */
export function ErrorNote({ error, onRetry }: { error: string; onRetry?: () => void }) {
  return (
    <div role="alert" className="rounded-lg border border-[var(--status-critical)]/40 p-4 text-sm">
      <Status kind="critical">Could not load data</Status>
      <p className="mt-2 text-muted-foreground">{error}</p>
      <p className="mt-1 text-muted-foreground">
        Check that the API is running (<code className="num">bun run api</code> or <code className="num">make run</code>).
      </p>
      {onRetry ? (
        <button type="button" onClick={onRetry} className="mt-3 rounded-md border px-3 py-1.5 text-sm hover:bg-muted active:translate-y-px">
          Try again
        </button>
      ) : null}
    </div>
  );
}

/** A small colour key for a series. */
export function Swatch({ color }: { color: string }) {
  return <span aria-hidden className="inline-block h-2 w-3 shrink-0 rounded-sm" style={{ background: color }} />;
}

/** A row of series names with their colour keys, so colour never carries identity alone. */
export function Legend({ items }: { items: Array<{ label: string; color: string }> }) {
  return (
    <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
      {items.map((i) => (
        <li key={i.label} className="inline-flex items-center gap-1.5">
          <Swatch color={i.color} />
          {i.label}
        </li>
      ))}
    </ul>
  );
}

/** Label and value, stacked. */
export function Field({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div>
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className="num">{value}</div>
    </div>
  );
}

/** Label and value on one row, for definition lists. */
export function Row({ label, value }: { label: string; value: ReactNode }) {
  return (
    <>
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="num text-right">{value}</dd>
    </>
  );
}

/** A plain table header cell in the shared style. */
export function Th({ children, className }: { children?: ReactNode; className?: string }) {
  return <th className={cn("h-8 px-2 text-left text-xs font-medium whitespace-nowrap text-muted-foreground", className)}>{children}</th>;
}

/** A column header that sorts, reachable by keyboard and announced to screen readers. */
export function SortTh({ children, className, active, ascending, onSort }: { children: ReactNode; className?: string; active: boolean; ascending: boolean; onSort: () => void }) {
  return (
    <th aria-sort={active ? (ascending ? "ascending" : "descending") : "none"} className={cn("h-8 px-2 text-left text-xs font-medium sm:whitespace-nowrap", className)}>
      <button type="button" onClick={onSort} className={cn("min-h-11 rounded-sm hover:text-foreground sm:min-h-0", active ? "text-foreground" : "text-muted-foreground")}>
        {children}
        <span aria-hidden className="ml-0.5 inline-block w-2">
          {active ? (ascending ? "↑" : "↓") : ""}
        </span>
      </button>
    </th>
  );
}
