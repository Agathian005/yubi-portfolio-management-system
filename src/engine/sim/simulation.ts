/**
 * The simulation driver. It wires the agents to one bus and one world, runs the day loop (open, trade,
 * close), records every series the API serves, and builds the API's views of the results.
 */

import type {
  ClientDetail,
  ClientRow,
  ComplianceView,
  DecisionRow,
  GroupName,
  MarketView,
  RegimeName,
  RunSummary,
} from "../../contracts/api";
import { AdversaryAgent } from "../agents/adversary";
import { AuditorAgent } from "../agents/auditor";
import { ClientServiceAgent } from "../agents/client-service";
import { ComplianceAgent } from "../agents/compliance";
import { Custodian } from "../agents/custodian";
import { ExecutionAgent } from "../agents/execution";
import { PortfolioManagerAgent } from "../agents/portfolio-manager";
import { RiskAgent } from "../agents/risk";
import { SuitabilityAgent } from "../agents/suitability";
import { TraderAgent } from "../agents/trader";
import { Bus } from "../core/bus";
import { fmtPct, notional, type Cents } from "../core/money";
import { Rng } from "../core/rng";
import { drawdownSeries, maxDrawdown, mean, percentile, round, stdev, TRADING_DAYS_PER_YEAR } from "../core/stats";
import { groupOf, groupValues } from "../domain/mandate";
import { GROUPS, type Client, type ComplianceDecision, type Fill, type Mandate } from "../domain/types";
import { MarketPath } from "../market/generator";
import { makeConfig, resolveInputs, type SimConfig } from "./config";
import { viewOf } from "./portfolio";
import { World } from "./world";

interface ClientTrack {
  nav: Cents[];
  twr: number[];
  bench: number[];
  benchWeights: Float64Array;
  benchVersion: number;
  returns: number[];
  allocation: Array<{ date: string } & Record<GroupName | "CASH", number>>;
  /** Total fills, and the most recent RECENT_FILLS of them. */
  fillCount: number;
  recentFills: Fill[];
  events: Array<{ day: number; kind: string; detail: string }>;
  rejected: number;
  fees: Cents;
  traded: Cents;
  rebalances: number;
  riskStart: number;
}

/** The finished run: the firm-level summary and one row per client. */
export interface SimulationResult {
  summary: RunSummary;
  clients: ClientRow[];
}

/** Recent fills kept per client for the detail view. */
const RECENT_FILLS = 300;
/** Allocation is sampled every this many days for the allocation chart. */
const ALLOCATION_SAMPLE_DAYS = 5;

/**
 * Wires the agents onto the bus and runs the day loop. Each day is a barrier:
 * market open → risk update → per-client (rotating order for fair access to
 * firm liquidity) flows/events → mandate → targets → orders → compliance →
 * execution → custody; then adversary, withdrawals, end-of-day audit, recording.
 */
export class Simulation {
  readonly cfg: SimConfig;
  readonly world: World;
  readonly bus = new Bus();
  readonly custodian: Custodian;
  readonly clientService: ClientServiceAgent;
  readonly suitability: SuitabilityAgent;
  readonly risk: RiskAgent;
  readonly pm: PortfolioManagerAgent;
  readonly trader: TraderAgent;
  readonly compliance: ComplianceAgent;
  readonly execution: ExecutionAgent;
  readonly auditor: AuditorAgent;
  readonly adversary: AdversaryAgent | null;
  readonly market: MarketPath;
  readonly source: string;
  private readonly tracks = new Map<string, ClientTrack>();
  private readonly aum: Cents[] = [];
  private readonly dayMs: number[] = [];
  private totalMs = 0;
  private ran = false;
  readonly runId: string;

  constructor(overrides: Partial<SimConfig> = {}) {
    this.cfg = makeConfig(overrides);
    const inputs = resolveInputs(this.cfg);
    this.source = inputs.source;
    const root = new Rng(this.cfg.seed);
    this.market = new MarketPath(inputs.universe, root.fork("market"), this.cfg);
    this.world = new World(this.market, inputs.universe.assets, inputs.clients);
    this.world.snapshot = this.market.day(0);
    this.runId = `seed${this.cfg.seed}-c${inputs.clients.length}-d${this.cfg.days}-s${this.cfg.stress}${this.cfg.adversarial ? "-adv" : ""}`;

    // Wiring order = dispatch order on shared topics.
    this.custodian = new Custodian(this.world);
    this.compliance = new ComplianceAgent(this.world, this.bus);
    this.execution = new ExecutionAgent(this.world, this.bus, this.compliance, this.custodian);
    this.auditor = new AuditorAgent(this.world, this.bus, this.cfg.strict);
    this.clientService = new ClientServiceAgent(this.world, this.bus, this.custodian);
    this.suitability = new SuitabilityAgent(this.world, this.bus, this.clientService);
    this.risk = new RiskAgent(this.world);
    this.pm = new PortfolioManagerAgent(this.world);
    this.trader = new TraderAgent(this.world, this.bus, this.compliance.issueCredential("trader"));
    this.adversary = this.cfg.adversarial
      ? new AdversaryAgent(this.world, this.bus, root.fork("adversary"), this.compliance.issueCredential("adversary"), this.cfg.adversaryIntensity)
      : null;

    for (const c of this.world.clients) {
      this.tracks.set(c.id, {
        nav: [],
        twr: [],
        bench: [],
        benchWeights: new Float64Array(this.world.assets.length + 1),
        benchVersion: -1,
        returns: [],
        allocation: [],
        fillCount: 0,
        recentFills: [],
        events: [],
        rejected: 0,
        fees: 0,
        traded: 0,
        rebalances: 0,
        riskStart: c.riskScore,
      });
    }
    this.bus.subscribe("fill", (f) => {
      const t = this.tracks.get(f.clientId);
      if (!t) return;
      t.fillCount++;
      t.recentFills.push(f);
      if (t.recentFills.length > 2 * RECENT_FILLS) t.recentFills.splice(0, RECENT_FILLS);
      t.fees += f.commissionCents + Math.abs(f.grossCents - notional(f.qty, this.world.mark(f.assetId), "floor"));
      t.traded += f.grossCents;
    });
    this.bus.subscribe("order.decision", (d) => {
      if (d.outcome !== "APPROVED") {
        const t = this.tracks.get(d.clientId);
        if (t && d.source === "trader") t.rejected++;
      }
    });
    this.bus.subscribe("client.event", (e) => this.tracks.get(e.clientId)?.events.push({ day: e.day, kind: e.kind, detail: e.detail }));
  }

  /** Next day to simulate. */
  get nextDay(): number {
    return this.dayMs.length;
  }

  /** Opens the market for the next day (snapshot + risk model) without trading. */
  open(): number {
    const day = this.nextDay;
    if (day >= this.cfg.days) throw new Error("simulation finished");
    this.world.day = day;
    this.world.snapshot = this.market.day(day);
    this.risk.update(day);
    return day;
  }

  /** Per-client trading phase for the opened day. */
  trade(day: number): void {
    const clients = this.world.clients;
    const n = clients.length;
    for (let k = 0; k < n; k++) {
      const idx = (k + day) % n; // rotate priority for firm-wide liquidity
      const c = clients[idx]!;
      const changed = this.clientService.startOfDay(c, day);
      const mandate = this.suitability.ensure(c, day, { profileChanged: changed, deRisk: this.risk.isDeRisked(c.id) });
      const decision = this.pm.decide(c, idx, day, mandate);
      if (decision) {
        this.tracks.get(c.id)!.rebalances++;
        this.trader.submit(this.trader.build(c, day, mandate, decision));
      }
    }
    this.adversary?.act(day);
  }

  /** Withdrawals, end-of-day audit and recording; closes the day. */
  close(day: number, startedAt: number): void {
    for (const c of this.world.clients) this.clientService.endOfDay(c, day);
    this.auditor.endOfDay(day);
    this.record(day);
    this.dayMs.push(performance.now() - startedAt);
  }

  /** Simulates one full day. */
  step(): number {
    const t0 = performance.now();
    const day = this.open();
    this.trade(day);
    this.close(day, t0);
    return day;
  }

  /** Simulate every remaining day and return the result. A Simulation runs once. */
  run(): SimulationResult {
    if (this.ran) throw new Error("simulation already ran");
    this.ran = true;
    const t0 = performance.now();
    while (this.nextDay < this.cfg.days) this.step();
    this.totalMs = performance.now() - t0;
    return { summary: this.summary(), clients: this.clientRows() };
  }

  private benchmarkWeights(m: Mandate): Float64Array {
    const assets = this.world.assets;
    const w = new Float64Array(assets.length + 1);
    const eq = assets.map((a, i) => ({ a, i })).filter(({ a }) => m.eligible[a.id] && groupOf(a) === "EQUITY");
    const fi = assets.map((a, i) => ({ a, i })).filter(({ a }) => m.eligible[a.id] && groupOf(a) === "FIXED_INCOME");
    const cash = m.minCashBps / 10_000;
    const eqShare = eq.length ? Math.min(0.8 * (m.groupBands.EQUITY.maxBps / 10_000), 1 - cash) : 0;
    const fiShare = fi.length ? 1 - cash - eqShare : 0;
    for (const { i } of eq) w[i] = eqShare / eq.length;
    for (const { i } of fi) w[i] = fiShare / fi.length;
    w[assets.length] = 1 - eqShare - fiShare;
    return w;
  }

  private record(day: number): void {
    const assets = this.world.assets;
    const n = assets.length;
    const px = this.market.prices[this.market.warmup + day]!;
    const prev = this.market.prices[this.market.warmup + Math.max(0, day - 1)]!;
    const rfDaily = this.market.cashYield / TRADING_DAYS_PER_YEAR;
    let aum = 0;
    for (const c of this.world.clients) {
      const t = this.tracks.get(c.id)!;
      const view = viewOf(this.world, c.id);
      const nav = view.nav;
      aum += nav;
      const prevNav = t.nav.length ? t.nav[t.nav.length - 1]! : c.initialCashCents;
      const flow = this.clientService.flowToday.get(c.id) ?? 0;
      const r = prevNav > 0 ? (nav - flow) / prevNav - 1 : 0;
      t.returns.push(r);
      t.nav.push(nav);
      const prevTwr = t.twr.length ? t.twr[t.twr.length - 1]! : 1;
      const twr = prevTwr * (1 + r);
      t.twr.push(twr);

      const m = this.world.mandates.get(c.id)!;
      if (t.benchVersion !== m.version) {
        t.benchWeights = this.benchmarkWeights(m);
        t.benchVersion = m.version;
      }
      let br = t.benchWeights[n]! * rfDaily;
      if (day > 0) for (let i = 0; i < n; i++) br += t.benchWeights[i]! * (px[i]! / prev[i]! - 1);
      t.bench.push((t.bench.length ? t.bench[t.bench.length - 1]! : 1) * (1 + br));

      const overlay = this.risk.observe(c.id, twr, c.drawdownTolerance);
      if (overlay.toggled) {
        this.bus.publish("client.event", {
          clientId: c.id,
          day,
          kind: overlay.deRisk ? "DERISK_ON" : "DERISK_OFF",
          detail: `drawdown ${fmtPct(overlay.drawdown)} vs tolerance ${fmtPct(c.drawdownTolerance, 0)}`,
        });
      }

      if (day % ALLOCATION_SAMPLE_DAYS === 0 || day === this.cfg.days - 1) {
        const groups = groupValues(assets, (_, i) => (nav > 0 ? view.values[i]! / nav : 0));
        t.allocation.push({ date: this.world.snapshot.date, ...groups, CASH: nav > 0 ? view.cash / nav : 0 });
      }
    }
    this.aum.push(aum);
  }

  private clientMetrics(c: Client) {
    const t = this.tracks.get(c.id)!;
    const days = t.returns.length;
    const years = days / TRADING_DAYS_PER_YEAR;
    const twrEnd = t.twr[days - 1] ?? 1;
    const rf = this.market.cashYield / TRADING_DAYS_PER_YEAR;
    const sd = stdev(t.returns);
    const vol = sd * Math.sqrt(TRADING_DAYS_PER_YEAR);
    const sharpe = sd > 0 ? ((mean(t.returns) - rf) / sd) * Math.sqrt(TRADING_DAYS_PER_YEAR) : 0;
    const avgNav = mean(t.nav) || 1;
    return {
      totalReturn: twrEnd - 1,
      cagr: years > 0 && twrEnd > 0 ? twrEnd ** (1 / years) - 1 : 0,
      vol,
      sharpe,
      maxDrawdown: maxDrawdown(t.twr),
      benchmarkReturn: (t.bench[days - 1] ?? 1) - 1,
      turnover: years > 0 ? t.traded / avgNav / years / 2 : 0,
    };
  }

  /** One summary row per client, for the clients table. */
  clientRows(): ClientRow[] {
    const episodes = new Map<string, number>();
    for (const e of this.auditor.episodes) episodes.set(e.clientId, (episodes.get(e.clientId) ?? 0) + 1);
    return this.world.clients.map((c) => this.clientRow(c, episodes.get(c.id) ?? 0));
  }

  private clientRow(c: Client, passiveEpisodes: number): ClientRow {
    const t = this.tracks.get(c.id)!;
    const m = this.clientMetrics(c);
    const p = this.world.profiles.get(c.id)!;
    const flags: string[] = [];
    if (this.clientService.withdrawals.get(c.id)!.deferredEvents > 0) flags.push("withdrawal deferred");
    if (!p.kycValid) flags.push("KYC expired");
    if (this.risk.isDeRisked(c.id)) flags.push("de-risked");
    if (p.riskScore !== t.riskStart) flags.push(`risk ${t.riskStart}→${p.riskScore}`);
    if (m.maxDrawdown > c.drawdownTolerance) flags.push("drawdown > tolerance");
    return {
      id: c.id,
      label: c.label,
      accountType: c.accountType,
      age: c.age,
      riskStart: t.riskStart,
      riskEnd: p.riskScore,
      startNavCents: c.initialCashCents,
      endNavCents: t.nav[t.nav.length - 1] ?? 0,
      totalReturn: m.totalReturn,
      cagr: m.cagr,
      vol: m.vol,
      sharpe: m.sharpe,
      maxDrawdown: m.maxDrawdown,
      drawdownTolerance: c.drawdownTolerance,
      benchmarkReturn: m.benchmarkReturn,
      trades: t.fillCount,
      rebalances: t.rebalances,
      feesCents: t.fees,
      passiveEpisodes,
      rejectedOrders: t.rejected,
      flags,
    };
  }

  private pct(xs: number[]) {
    return { p50: percentile(xs, 50), p95: percentile(xs, 95), p99: percentile(xs, 99), max: xs.length ? Math.max(...xs) : 0 };
  }

  /** The firm-level report: invariants, compliance counts, performance, timing and the market. */
  summary(): RunSummary {
    const v = this.auditor.violations;
    const byCode: Record<string, number> = {};
    for (const x of v) byCode[x.code] = (byCode[x.code] ?? 0) + 1;
    const count = (...codes: string[]) => codes.reduce((s, c) => s + (byCode[c] ?? 0), 0);
    const settlementFailures = Object.entries(this.execution.stats.rejected)
      .filter(([k]) => k.startsWith("SETTLEMENT_"))
      .reduce((s, [, n]) => s + n, 0);
    const rows = this.clientRows();
    const metrics = this.world.clients.map((c) => this.clientMetrics(c));
    const closed = this.auditor.episodes.flatMap((e) => (e.endDay === null ? [] : [e.endDay - e.startDay]));
    const byKind: Record<string, number> = {};
    for (const e of this.auditor.episodes) byKind[e.kind] = (byKind[e.kind] ?? 0) + 1;
    const regimeDays: Record<RegimeName, number> = { CALM: 0, STRESSED: 0, CRISIS: 0 };
    for (let d = 0; d < this.nextDay; d++) regimeDays[this.market.regimes[this.market.warmup + d]!]++;
    let contributions = 0;
    for (const c of this.world.clients) for (const f of c.cashflows) if (f.kind === "CONTRIBUTION" && f.day < this.cfg.days) contributions += f.amountCents;
    let paid = 0;
    let deferred = 0;
    for (const s of this.clientService.withdrawals.values()) paid += s.paidCents;
    for (const r of this.world.reserved.values()) deferred += r;
    const startAum = this.world.clients.reduce((s, c) => s + c.initialCashCents, 0);

    let adversary: RunSummary["adversary"] = null;
    if (this.adversary) {
      adversary = {
        attempts: this.adversary.attempts.length,
        byAttack: { ...this.adversary.byAttack },
        resizedAndFilled: this.adversary.attempts.reduce((s, a) => s + a.filledOrders, 0),
        executionRejections: { ...this.execution.stats.rejected },
      };
    }

    const invariants = {
      activeBreaches: count("ACTIVE_CONCENTRATION_BREACH", "ACTIVE_GROUP_BREACH", "ACTIVE_CASH_FLOOR_BREACH", "LIQUIDITY_BREACH", "KYC_FROZEN_TRADE", "HALTED_TRADE"),
      unsuitableTrades: count("UNSUITABLE_TRADE"),
      doubleFills: count("DOUBLE_FILL"),
      ledgerMismatches: count("LEDGER_MISMATCH", "NON_INTEGER_LEDGER"),
      negativeCash: count("NEGATIVE_CASH"),
      shortPositions: count("SHORT_POSITION"),
      fillsWithoutApproval: count("FILL_WITHOUT_APPROVAL", "FILL_EXCEEDS_APPROVAL"),
      liquidityBreaches: count("LIQUIDITY_BREACH"),
      settlementFailures,
    };
    const passed = v.length === 0 && settlementFailures === 0;

    return {
      runId: this.runId,
      config: {
        seed: this.cfg.seed,
        clients: this.world.clients.length,
        days: this.cfg.days,
        stress: this.cfg.stress,
        adversarial: this.cfg.adversarial,
        adversaryIntensity: this.cfg.adversaryIntensity,
        dataSource: this.source,
      },
      period: { start: this.market.dates[this.market.warmup]!, end: this.market.dates[this.market.warmup + Math.max(0, this.nextDay - 1)]!, tradingDays: this.nextDay },
      market: {
        assets: this.world.assets.length,
        cashYield: this.market.cashYield,
        regimeDays,
        shocks: this.market.shocks.map((s) => ({ day: s.day, date: this.market.dates[this.market.warmup + s.day] ?? "", kind: s.kind, label: s.label })),
      },
      aum: {
        startCents: startAum,
        endCents: this.aum[this.aum.length - 1] ?? 0,
        contributionsCents: contributions,
        withdrawalsPaidCents: paid,
        withdrawalsDeferredCents: deferred,
        feesCents: rows.reduce((s, r) => s + r.feesCents, 0),
      },
      performance: {
        medianCagr: percentile(metrics.map((m) => m.cagr), 50),
        medianVol: percentile(metrics.map((m) => m.vol), 50),
        medianSharpe: percentile(metrics.map((m) => m.sharpe), 50),
        medianMaxDrawdown: percentile(metrics.map((m) => m.maxDrawdown), 50),
        worstMaxDrawdown: Math.max(0, ...metrics.map((m) => m.maxDrawdown)),
        medianExcessVsBenchmark: percentile(metrics.map((m) => m.totalReturn - m.benchmarkReturn), 50),
        pctClientsWithinDrawdownTolerance: rows.filter((r) => r.maxDrawdown <= r.drawdownTolerance).length / Math.max(1, rows.length),
        annualTurnoverMedian: percentile(metrics.map((m) => m.turnover), 50),
      },
      invariants: {
        passed,
        ...invariants,
        violationsByCode: byCode,
        checks: { ...this.auditor.counters },
        sampleViolations: v.slice(0, 20),
      },
      passive: {
        episodes: this.auditor.episodes.length,
        byKind,
        medianDaysToCure: percentile(closed, 50),
        maxDaysToCure: closed.length ? Math.max(...closed) : 0,
        openAtEnd: this.auditor.episodes.filter((e) => e.endDay === null).length,
        haltBlocked: this.auditor.episodes.filter((e) => e.blockedByHalt).length,
      },
      compliance: structuredClone(this.compliance.stats),
      execution: {
        fills: this.execution.stats.fills,
        grossCents: this.execution.stats.grossCents,
        commissionCents: this.execution.stats.commissionCents,
        rejected: { ...this.execution.stats.rejected },
      },
      adversary,
      pm: { rebalances: this.pm.stats.rebalances, byReason: { ...this.pm.stats.byReason }, optimizerMs: this.pct(this.pm.stats.solveMs), infeasible: this.pm.stats.infeasible },
      timing: {
        totalMs: this.totalMs || this.dayMs.reduce((a, b) => a + b, 0),
        perDayMs: this.pct(this.dayMs),
        clientDaysPerSec: this.totalMs > 0 ? round((this.world.clients.length * this.nextDay) / (this.totalMs / 1000), 1) : 0,
      },
      aggregateSeries: {
        dates: this.simulated(this.market.dates),
        aumCents: [...this.aum],
        regime: this.simulated(this.market.regimes),
      },
    };
  }

  private date(day: number): string {
    return this.market.dates[this.market.warmup + day] ?? "";
  }

  /** The simulated days so far of a series that also covers the warm-up. */
  private simulated<T>(series: readonly T[], days = this.nextDay): T[] {
    return series.slice(this.market.warmup, this.market.warmup + days);
  }

  private decisionRow(d: ComplianceDecision): DecisionRow {
    return {
      day: d.day,
      date: this.date(d.day),
      orderId: d.orderId,
      clientId: d.clientId,
      assetId: d.assetId,
      side: d.side,
      source: d.source,
      intent: d.intent,
      requestedQty: d.requestedQty,
      approvedQty: d.approvedQty,
      outcome: d.outcome,
      reasons: d.reasons,
      ...(d.detail ? { detail: d.detail } : {}),
    };
  }

  /** Everything the client detail page shows for one account, or null for an unknown id. */
  clientDetail(id: string): ClientDetail | null {
    const c = this.world.clientsById.get(id);
    if (!c) return null;
    const t = this.tracks.get(id)!;
    const row = this.clientRow(c, this.auditor.episodes.filter((e) => e.clientId === id).length);
    const p = this.world.profiles.get(id)!;
    const m = this.world.mandates.get(id)!;
    const view = viewOf(this.world, id);
    const groupCaps = Object.fromEntries(GROUPS.map((g) => [g, m.groupBands[g].maxBps / 10_000])) as Record<GroupName, number>;
    return {
      row,
      profile: {
        age: p.age,
        accountType: p.accountType,
        riskScore: p.riskScore,
        horizonYears: p.horizonYears,
        sophisticated: p.sophisticated,
        kycValid: p.kycValid,
      },
      mandate: {
        version: m.version,
        effectiveDay: m.effectiveDay,
        maxAssetRisk: m.maxAssetRisk,
        volCap: m.volCap,
        minCash: m.minCashBps / 10_000,
        groupCaps,
        ineligible: { ...m.ineligibleReason },
      },
      mandateHistory: this.suitability.history.filter((h) => h.clientId === id).map((h) => ({ day: h.day, date: this.date(h.day), version: h.version, reason: h.reason })),
      series: {
        dates: this.simulated(this.market.dates, t.nav.length),
        navCents: [...t.nav],
        twr: [...t.twr],
        benchmark: [...t.bench],
        drawdown: drawdownSeries(t.twr),
      },
      allocation: t.allocation,
      holdings: this.world.assets.flatMap((a, i) => {
        const qtyMilli = this.world.accounts.get(id)!.qty(a.id);
        if (qtyMilli <= 0) return [];
        const valueCents = view.values[i]!;
        return [{ assetId: a.id, name: a.name, qtyMilli, valueCents, weight: view.nav > 0 ? valueCents / view.nav : 0, limit: (m.maxAssetWeightBps[a.id] ?? 0) / 10_000 }];
      }),
      // Newest first, like every list in the API.
      trades: t.recentFills.slice(-RECENT_FILLS).reverse().map((f) => ({
        day: f.day,
        date: this.date(f.day),
        orderId: f.orderId,
        assetId: f.assetId,
        side: f.side,
        qtyMilli: f.qty,
        priceCents: f.execPriceCents,
        grossCents: f.grossCents,
        commissionCents: f.commissionCents,
        intent: f.intent,
      })),
      decisions: this.complianceView({ clientId: id, outcome: "NOT_APPROVED", limit: RECENT_FILLS }).decisions,
      events: t.events.map((e) => ({ day: e.day, date: this.date(e.day), kind: e.kind, detail: e.detail })),
    };
  }

  /** Decisions matching the filter, newest first. `NOT_APPROVED` matches resized and rejected orders. */
  complianceView(filter: { outcome?: string; source?: string; reason?: string; clientId?: string; limit?: number; offset?: number } = {}): ComplianceView {
    const outcomeMatches = (o: ComplianceDecision["outcome"]) => !filter.outcome || (filter.outcome === "NOT_APPROVED" ? o !== "APPROVED" : o === filter.outcome);
    const rows = this.compliance.log.filter(
      (d) =>
        outcomeMatches(d.outcome) &&
        (!filter.source || d.source === filter.source) &&
        (!filter.reason || d.reasons.includes(filter.reason as never)) &&
        (!filter.clientId || d.clientId === filter.clientId),
    );
    const offset = filter.offset ?? 0;
    const limit = filter.limit ?? 200;
    return {
      stats: structuredClone(this.compliance.stats),
      total: rows.length,
      decisions: rows.slice(Math.max(0, rows.length - offset - limit), rows.length - offset).reverse().map((d) => this.decisionRow(d)),
    };
  }

  /** Each product's price as an index (100 on the first simulated day), plus regimes and shocks. */
  marketView(): MarketView {
    const w = this.market.warmup;
    const dates = this.simulated(this.market.dates);
    const index: Record<string, number[]> = {};
    this.world.assets.forEach((a, i) => {
      const base = this.market.prices[w]![i]!;
      index[a.id] = dates.map((_, d) => Math.round((this.market.prices[w + d]![i]! / base) * 10_000) / 100);
    });
    return {
      assets: this.world.assets.map((a) => ({ id: a.id, name: a.name, assetClass: a.assetClass, riskRating: a.riskRating, tags: a.tags })),
      dates,
      index,
      regime: this.simulated(this.market.regimes),
      halts: this.market.shocks.filter((s) => s.kind === "HALT").map((s) => ({ assetId: s.assetId!, day: s.day, duration: s.duration ?? 1 })),
    };
  }
}

