"use client";

// Loaded lazily through ./lazy-charts; import chart components from there, not from here.

import { Area, AreaChart, Bar, BarChart, CartesianGrid, Line, LineChart, ReferenceArea, ReferenceLine, XAxis, YAxis } from "recharts";
import type { RegimeName } from "@contracts/api";
import { ChartContainer, ChartTooltip, ChartTooltipContent, type ChartConfig } from "@/components/ui/chart";
import { downsample, pct, usd } from "@/lib/api";
import { Legend } from "./bits";
import { CHART_INK, REGIME_FILL, SERIES } from "./palette";

// Shared chart chrome: one recessive grid, quiet axes, dates as YY-MM.
const MARGIN = { left: 8, right: 8 };
const AXIS = { tickLine: false, axisLine: false, tickMargin: 8, fontSize: 11 } as const;
const DATE_AXIS = { ...AXIS, dataKey: "date", tickFormatter: (d: string) => d.slice(2, 7), minTickGap: 48 } as const;
const GRID = <CartesianGrid vertical={false} strokeOpacity={0.15} />;
const percentTick = (v: number) => `${v.toFixed(0)}%`;

/** Shaded backgrounds for each run of stressed or crisis days. */
function regimeAreas(points: Array<{ date: string; regime: RegimeName }>) {
  const areas = [];
  let start = 0;
  for (let i = 1; i <= points.length; i++) {
    const prev = points[i - 1]!;
    if (i < points.length && points[i]!.regime === prev.regime) continue;
    if (prev.regime !== "CALM") {
      areas.push(<ReferenceArea key={start} x1={points[start]!.date} x2={prev.date} fill={REGIME_FILL[prev.regime]} fillOpacity={0.9} ifOverflow="extendDomain" />);
    }
    start = i;
  }
  return areas;
}

const REGIME_LEGEND = [
  { label: "Stressed regime", color: REGIME_FILL.STRESSED },
  { label: "Crisis regime", color: REGIME_FILL.CRISIS },
];

/** Firm assets under management over time, with stressed and crisis regimes shaded. */
export function AumChart({ dates, aum, regime }: { dates: string[]; aum: number[]; regime: RegimeName[] }) {
  const data = downsample(dates.map((date, i) => ({ date, aum: aum[i]! / 100, regime: regime[i]! })));
  const config = { aum: { label: "Assets under management", color: SERIES[0] } } satisfies ChartConfig;
  return (
    <div className="space-y-2">
      <ChartContainer config={config} className="aspect-auto h-64 w-full">
        <AreaChart data={data} margin={MARGIN}>
          {GRID}
          {regimeAreas(data)}
          <XAxis {...DATE_AXIS} />
          <YAxis {...AXIS} width={64} tickFormatter={(v: number) => usd(v * 100, true)} domain={["auto", "auto"]} />
          <ChartTooltip cursor={{ strokeOpacity: 0.4 }} content={<ChartTooltipContent formatter={(v) => usd(Number(v) * 100)} />} />
          <Area dataKey="aum" type="monotone" stroke="var(--color-aum)" strokeWidth={2} fill="var(--color-aum)" fillOpacity={0.12} />
        </AreaChart>
      </ChartContainer>
      <Legend items={REGIME_LEGEND} />
    </div>
  );
}

/** Cumulative time-weighted return against the client's policy benchmark (dashed). */
export function PerformanceChart({ dates, twr, benchmark }: { dates: string[]; twr: number[]; benchmark: number[] }) {
  const data = downsample(dates.map((date, i) => ({ date, portfolio: (twr[i]! - 1) * 100, benchmark: (benchmark[i]! - 1) * 100 })));
  const config = { portfolio: { label: "Portfolio", color: SERIES[0] }, benchmark: { label: "Policy benchmark", color: SERIES[1] } } satisfies ChartConfig;
  return (
    <div className="space-y-2">
      <ChartContainer config={config} className="aspect-auto h-56 w-full">
        <LineChart data={data} margin={MARGIN}>
          {GRID}
          <XAxis {...DATE_AXIS} />
          <YAxis {...AXIS} width={48} tickFormatter={percentTick} />
          <ReferenceLine y={0} stroke={CHART_INK} />
          <ChartTooltip content={<ChartTooltipContent formatter={(v, name) => `${config[name as keyof typeof config].label}: ${Number(v).toFixed(2)}%`} />} />
          <Line dataKey="portfolio" type="monotone" stroke="var(--color-portfolio)" strokeWidth={2} dot={false} />
          <Line dataKey="benchmark" type="monotone" stroke="var(--color-benchmark)" strokeWidth={2} dot={false} strokeDasharray="4 3" />
        </LineChart>
      </ChartContainer>
      <Legend
        items={[
          { label: "Portfolio (time-weighted)", color: SERIES[0] },
          { label: "Policy benchmark (dashed)", color: SERIES[1] },
        ]}
      />
    </div>
  );
}

/** Fall from the running peak, with the client's tolerance as a dashed line. */
export function DrawdownChart({ dates, drawdown, tolerance }: { dates: string[]; drawdown: number[]; tolerance: number }) {
  const data = downsample(dates.map((date, i) => ({ date, drawdown: -drawdown[i]! * 100 })));
  const config = { drawdown: { label: "Drawdown", color: SERIES[0] } } satisfies ChartConfig;
  return (
    <ChartContainer config={config} className="aspect-auto h-40 w-full">
      <AreaChart data={data} margin={MARGIN}>
        {GRID}
        <XAxis {...DATE_AXIS} />
        <YAxis {...AXIS} width={48} tickFormatter={percentTick} domain={[Math.min(-tolerance * 110, -1), 0]} />
        <ReferenceLine
          y={-tolerance * 100}
          stroke="var(--caution-ink)"
          strokeDasharray="4 3"
          label={{ value: `tolerance −${pct(tolerance, 0)}`, fill: CHART_INK, fontSize: 11, position: "insideBottomLeft" }}
        />
        <ChartTooltip content={<ChartTooltipContent formatter={(v) => `Drawdown ${Number(v).toFixed(2)}%`} />} />
        <Area dataKey="drawdown" type="monotone" stroke="var(--color-drawdown)" strokeWidth={2} fill="var(--color-drawdown)" fillOpacity={0.15} />
      </AreaChart>
    </ChartContainer>
  );
}

const GROUPS = { FIXED_INCOME: "Fixed income", EQUITY: "Equity", REAL_ASSETS: "Real assets", ALTERNATIVES: "Alternatives", CASH: "Cash" } as const;
type GroupKey = keyof typeof GROUPS;
const GROUP_KEYS = Object.keys(GROUPS) as GroupKey[];

/** Stacked share of the account in each asset group and cash, over time. */
export function AllocationChart({ rows }: { rows: Array<{ date: string } & Record<GroupKey, number>> }) {
  const config = Object.fromEntries(GROUP_KEYS.map((g, i) => [g, { label: GROUPS[g], color: SERIES[i] }])) satisfies ChartConfig;
  return (
    <div className="space-y-2">
      <ChartContainer config={config} className="aspect-auto h-56 w-full">
        <AreaChart data={rows} margin={MARGIN} stackOffset="expand">
          {GRID}
          <XAxis {...DATE_AXIS} />
          <YAxis {...AXIS} width={40} tickFormatter={(v: number) => `${Math.round(v * 100)}%`} />
          <ChartTooltip content={<ChartTooltipContent formatter={(v, name) => `${GROUPS[name as GroupKey]}: ${pct(Number(v))}`} />} />
          {GROUP_KEYS.map((g) => (
            <Area key={g} dataKey={g} stackId="allocation" type="step" stroke="var(--card)" strokeWidth={1} fill={`var(--color-${g})`} fillOpacity={0.85} />
          ))}
        </AreaChart>
      </ChartContainer>
      <Legend items={GROUP_KEYS.map((g, i) => ({ label: GROUPS[g], color: SERIES[i]! }))} />
    </div>
  );
}

/** Horizontal bars counting compliance stops by reason, labelled with their values. */
export function ReasonBars({ data }: { data: Array<{ reason: string; count: number }> }) {
  const config = { count: { label: "Orders", color: SERIES[0] } } satisfies ChartConfig;
  return (
    <ChartContainer config={config} className="aspect-auto w-full" style={{ height: Math.max(80, data.length * 26 + 24) }}>
      <BarChart data={data} layout="vertical" margin={{ left: 8, right: 24 }}>
        <XAxis type="number" hide />
        <YAxis type="category" dataKey="reason" {...AXIS} width={150} />
        <ChartTooltip cursor={{ fillOpacity: 0.08 }} content={<ChartTooltipContent formatter={(v) => `${Number(v).toLocaleString()} orders`} />} />
        <Bar dataKey="count" fill="var(--color-count)" radius={4} barSize={14} label={{ position: "right", fill: CHART_INK, fontSize: 11 }} />
      </BarChart>
    </ChartContainer>
  );
}

/** Each series brings its own colour, so a product keeps its colour as others are added or removed. */
export function PriceChart({ dates, series, regime }: { dates: string[]; series: Array<{ id: string; color: string; values: number[] }>; regime: RegimeName[] }) {
  const data = downsample(dates.map((date, i) => ({ date, regime: regime[i]!, ...Object.fromEntries(series.map((s) => [s.id, s.values[i]])) })));
  const config = Object.fromEntries(series.map((s) => [s.id, { label: s.id, color: s.color }])) satisfies ChartConfig;
  return (
    <div className="space-y-2">
      <ChartContainer config={config} className="aspect-auto h-80 w-full">
        <LineChart data={data} margin={MARGIN}>
          {GRID}
          {regimeAreas(data)}
          <XAxis {...DATE_AXIS} />
          <YAxis {...AXIS} width={44} domain={["auto", "auto"]} />
          <ReferenceLine y={100} stroke={CHART_INK} />
          <ChartTooltip content={<ChartTooltipContent formatter={(v, name) => `${name}: ${Number(v).toFixed(1)}`} />} />
          {series.map((s) => (
            <Line key={s.id} dataKey={s.id} type="monotone" stroke={s.color} strokeWidth={2} dot={false} />
          ))}
        </LineChart>
      </ChartContainer>
      <Legend items={[...series.map((s) => ({ label: s.id, color: s.color })), ...REGIME_LEGEND]} />
    </div>
  );
}
