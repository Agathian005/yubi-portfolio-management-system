import type { ClientRow } from "@contracts/api";
import { pct } from "@/lib/api";

/** Plot height in SVG units; the width is one slot per account. */
const PLOT_HEIGHT = 100;
const SLOT_WIDTH = 10;
const BAR_WIDTH = 6;
/** The scale always shows the tolerance line with some air above it. */
const MIN_SCALE = 1.25;

interface Headroom {
  id: string;
  label: string;
  /** Worst fall as a share of the client's stated tolerance: 1 means the fall reached it. */
  used: number;
  maxDrawdown: number;
  tolerance: number;
}

/** Accounts ordered from the one that came closest to its loss tolerance down. */
function headroomOf(clients: readonly ClientRow[]): Headroom[] {
  return clients
    .filter((c) => c.drawdownTolerance > 0)
    .map((c) => ({ id: c.id, label: c.label, used: c.maxDrawdown / c.drawdownTolerance, maxDrawdown: c.maxDrawdown, tolerance: c.drawdownTolerance }))
    .sort((a, b) => b.used - a.used);
}

/** One sentence on the closest account, and on how many went past their tolerance. */
function summarise(over: number, worst: Headroom): string {
  const closest = `${worst.label} at ${pct(worst.used, 0)}`;
  if (over === 0) return `Every account stayed under. Closest: ${closest}.`;
  return over === 1 ? `One account went past it: ${closest}.` : `${over} accounts went past it; furthest: ${closest}.`;
}

/**
 * The firm in one picture: every account's worst fall, measured against the
 * loss its client said they could tolerate, one bar per account, closest
 * first. The dashed line is each client's own tolerance. Tolerance is a target
 * the manager de-risks toward, not a compliance limit, so a bar may cross it
 * without a breach; those bars turn amber and the caption says so.
 *
 * Plain SVG rather than a chart library, so it draws in the first view.
 */
export function HeadroomStrip({ clients }: { clients: readonly ClientRow[] }) {
  const rows = headroomOf(clients);
  if (rows.length === 0) return null;

  const scale = Math.max(MIN_SCALE, rows[0]!.used * 1.05);
  const y = (share: number) => PLOT_HEIGHT * (1 - share / scale);
  const toleranceTop = `${(y(1) / PLOT_HEIGHT) * 100}%`;
  const over = rows.filter((r) => r.used > 1).length;
  const median = rows[Math.floor(rows.length / 2)]!.used;
  const worst = rows[0]!;

  return (
    <figure className="space-y-3">
      <figcaption className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1">
        <h2 className="text-base font-semibold">How far each account fell, against the loss its client said they could take</h2>
        <p className="text-sm text-muted-foreground">
          {summarise(over, worst)} Median {pct(median, 0)}.
        </p>
      </figcaption>
      <div className="relative">
        <svg viewBox={`0 0 ${rows.length * SLOT_WIDTH} ${PLOT_HEIGHT}`} preserveAspectRatio="none" className="block h-36 w-full sm:h-44" role="img" aria-label={`${rows.length} accounts. ${over} exceeded their drawdown tolerance. The closest, ${worst.label}, used ${pct(worst.used, 0)} of it.`}>
          {rows.map((r, i) => (
            <rect
              key={r.id}
              x={i * SLOT_WIDTH + (SLOT_WIDTH - BAR_WIDTH) / 2}
              y={y(r.used)}
              width={BAR_WIDTH}
              height={PLOT_HEIGHT - y(r.used)}
              fill={r.used > 1 ? "var(--status-warning)" : "var(--ledger-blue)"}
            >
              <title>{`${r.label} (${r.id}): fell ${pct(r.maxDrawdown)} against a ${pct(r.tolerance, 0)} tolerance, ${pct(r.used, 0)} of it`}</title>
            </rect>
          ))}
          <line x1={0} x2={rows.length * SLOT_WIDTH} y1={y(1)} y2={y(1)} stroke="var(--ink)" strokeDasharray="4 3" vectorEffect="non-scaling-stroke" />
          <line x1={0} x2={rows.length * SLOT_WIDTH} y1={PLOT_HEIGHT} y2={PLOT_HEIGHT} stroke="var(--rule)" vectorEffect="non-scaling-stroke" />
        </svg>
        <span className="absolute right-0 -translate-y-full bg-card pb-0.5 pl-2 text-xs font-medium" style={{ top: toleranceTop }}>
          Client's tolerance
        </span>
      </div>
      <div className="flex flex-wrap justify-between gap-x-6 gap-y-1 text-xs text-muted-foreground">
        <span>Closest to tolerance</span>
        <span className="order-last basis-full sm:order-none sm:basis-auto">Tolerance guides de-risking; it is not a compliance limit, so crossing it is not a breach.</span>
        <span>Furthest from it</span>
      </div>
    </figure>
  );
}
