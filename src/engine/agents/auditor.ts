import type { Bus } from "../core/bus";
import { portfolioVol } from "../core/linalg";
import { notional, ratioWithinBps, type Cents } from "../core/money";
import type { ProfileState } from "../domain/mandate";
import { CLASS_GROUP, GROUPS, type Asset, type ComplianceDecision, type Fill, type Group } from "../domain/types";
import { JournalReplay } from "../ledger/account";
import { FIRM_PARTICIPATION_CAP, ORDER_PARTICIPATION_CAP } from "../market/costs";
import type { World } from "../sim/world";

/** The auditor's vol check tolerates this relative rounding over the cap. */
const VOL_CAP_TOLERANCE = 1.0001;

/** A broken invariant. Any violation fails the run. */
export type ViolationCode =
  | "NEGATIVE_CASH"
  | "SHORT_POSITION"
  | "NON_INTEGER_LEDGER"
  | "LEDGER_MISMATCH"
  | "DOUBLE_FILL"
  | "FILL_WITHOUT_APPROVAL"
  | "FILL_EXCEEDS_APPROVAL"
  | "UNSUITABLE_TRADE"
  | "KYC_FROZEN_TRADE"
  | "HALTED_TRADE"
  | "ACTIVE_CONCENTRATION_BREACH"
  | "ACTIVE_GROUP_BREACH"
  | "ACTIVE_CASH_FLOOR_BREACH"
  | "LIQUIDITY_BREACH";

/** One broken invariant, on one day, in one account. */
export interface Violation {
  day: number;
  clientId: string;
  code: ViolationCode;
  detail: string;
}

/** A limit the account drifted past without trading, because prices moved. */
export type PassiveKind = "UNSUITABLE_HOLDING" | "CONCENTRATION" | "GROUP" | "CASH_FLOOR" | "VOL_CAP";

/**
 * A stretch of days during which an account sat past a limit because the market moved, not because of a trade.
 * The trader must cure it; the auditor measures how long that took.
 */
export interface PassiveEpisode {
  clientId: string;
  kind: PassiveKind;
  key: string;
  startDay: number;
  endDay: number | null;
  /** True when the position could not be traded (halted) for part of the episode. */
  blockedByHalt: boolean;
}

/**
 * Independent post-trade auditor. Shares no decision code with Compliance:
 * suitability is re-derived from raw profile facts with its own rule table,
 * cash/positions are recomputed from the journal, and limits are re-checked on
 * end-of-day state. Breaches are classified as *active* (caused by a trade:
 * must be zero) or *passive* (market drift / halts / profile change: tracked
 * as episodes with time-to-cure).
 */
export class AuditorAgent {
  readonly violations: Violation[] = [];
  readonly episodes: PassiveEpisode[] = [];
  private readonly open = new Map<string, PassiveEpisode>();
  /** Approved but not yet filled; an entry is consumed by its fill. */
  private readonly approvedQty = new Map<string, { qty: number; side: string; clientId: string }>();
  private readonly filledOrders = new Set<string>();
  private readonly replays = new Map<string, JournalReplay>();
  private fillsToday: Fill[] = [];
  readonly counters = { fillsAudited: 0, buysAudited: 0, clientDaysAudited: 0 };

  constructor(
    private readonly world: World,
    bus: Bus,
    private readonly strict: boolean,
  ) {
    bus.subscribe("order.decision", (d) => this.onDecision(d));
    bus.subscribe("fill", (f) => this.onFill(f));
  }

  private onDecision(d: ComplianceDecision): void {
    if (d.approvedQty > 0) this.approvedQty.set(d.orderId, { qty: d.approvedQty, side: d.side, clientId: d.clientId });
  }

  private onFill(f: Fill): void {
    this.counters.fillsAudited++;
    if (this.filledOrders.has(f.orderId)) this.flag(f.day, f.clientId, "DOUBLE_FILL", `order ${f.orderId} filled twice`);
    this.filledOrders.add(f.orderId);
    const appr = this.approvedQty.get(f.orderId);
    this.approvedQty.delete(f.orderId);
    if (!appr) this.flag(f.day, f.clientId, "FILL_WITHOUT_APPROVAL", `order ${f.orderId}`);
    else if (f.qty > appr.qty || appr.side !== f.side || appr.clientId !== f.clientId) {
      this.flag(f.day, f.clientId, "FILL_EXCEEDS_APPROVAL", `order ${f.orderId}: fill ${f.qty} vs approved ${appr.qty}`);
    }
    if (this.world.isHalted(f.assetId)) this.flag(f.day, f.clientId, "HALTED_TRADE", f.assetId);
    if (f.qty > Math.floor(this.world.adv(f.assetId) * ORDER_PARTICIPATION_CAP)) this.flag(f.day, f.clientId, "LIQUIDITY_BREACH", `${f.assetId} order > ${ORDER_PARTICIPATION_CAP * 100}% ADV`);
    if (f.side === "BUY") {
      this.counters.buysAudited++;
      const p = this.world.profiles.get(f.clientId)!;
      const asset = this.world.asset(f.assetId)!;
      const why = independentSuitability(asset, p);
      if (why) this.flag(f.day, f.clientId, "UNSUITABLE_TRADE", `${f.assetId}: ${why}`);
      if (!p.kycValid) this.flag(f.day, f.clientId, "KYC_FROZEN_TRADE", f.assetId);
    }
    this.fillsToday.push(f);
  }

  private flag(day: number, clientId: string, code: ViolationCode, detail: string): void {
    this.violations.push({ day, clientId, code, detail });
    if (this.strict) throw new Error(`AUDIT VIOLATION ${code} ${clientId} day ${day}: ${detail}`);
  }

  /** End-of-day audit across all clients (after withdrawals are paid). */
  endOfDay(day: number): void {
    const boughtByClient = new Map<string, Set<string>>();
    const firm = new Map<string, number>();
    for (const f of this.fillsToday) {
      if (f.side === "BUY") {
        let s = boughtByClient.get(f.clientId);
        if (!s) boughtByClient.set(f.clientId, (s = new Set()));
        s.add(f.assetId);
      }
      firm.set(f.assetId, (firm.get(f.assetId) ?? 0) + f.qty);
    }
    for (const [assetId, q] of firm) {
      if (q > Math.floor(this.world.adv(assetId) * FIRM_PARTICIPATION_CAP)) this.flag(day, "FIRM", "LIQUIDITY_BREACH", `${assetId} firm volume ${q} > ${FIRM_PARTICIPATION_CAP * 100}% ADV`);
    }

    for (const c of this.world.clients) {
      this.counters.clientDaysAudited++;
      const acct = this.world.accounts.get(c.id)!;
      if (!Number.isSafeInteger(acct.cash)) this.flag(day, c.id, "NON_INTEGER_LEDGER", `cash ${acct.cash}`);
      if (acct.cash < 0) this.flag(day, c.id, "NEGATIVE_CASH", `cash ${acct.cash}`);
      for (const [id, q] of acct.positions()) {
        if (!Number.isSafeInteger(q)) this.flag(day, c.id, "NON_INTEGER_LEDGER", `${id} qty ${q}`);
        if (q < 0) this.flag(day, c.id, "SHORT_POSITION", `${id} qty ${q}`);
      }
      let replay = this.replays.get(c.id);
      if (!replay) this.replays.set(c.id, (replay = new JournalReplay()));
      replay.advance(acct.journal());
      if (replay.cash !== acct.cash) this.flag(day, c.id, "LEDGER_MISMATCH", `cash ${acct.cash} vs replay ${replay.cash}`);
      if (replay.positions.size !== acct.positions().size) this.flag(day, c.id, "LEDGER_MISMATCH", "position count");
      for (const [id, q] of acct.positions()) if (replay.positions.get(id) !== q) this.flag(day, c.id, "LEDGER_MISMATCH", `${id}`);

      const mandate = this.world.mandates.get(c.id);
      if (!mandate) continue;
      const values = new Map<string, Cents>();
      const groups = new Map<Group, Cents>();
      let nav = acct.cash;
      for (const a of this.world.assets) {
        const v = notional(acct.qty(a.id), this.world.mark(a.id), "floor");
        values.set(a.id, v);
        groups.set(CLASS_GROUP[a.assetClass], (groups.get(CLASS_GROUP[a.assetClass]) ?? 0) + v);
        nav += v;
      }

      // Active-breach attribution: anything bought today must be within limits at EOD.
      const bought = boughtByClient.get(c.id);
      if (bought) {
        const touchedGroups = new Set<Group>();
        for (const id of bought) {
          const a = this.world.asset(id)!;
          touchedGroups.add(CLASS_GROUP[a.assetClass]);
          if (!ratioWithinBps(values.get(id) ?? 0, nav, mandate.maxAssetWeightBps[id] ?? 0)) {
            this.flag(day, c.id, "ACTIVE_CONCENTRATION_BREACH", `${id} ${(((values.get(id) ?? 0) / nav) * 100).toFixed(3)}% > ${(mandate.maxAssetWeightBps[id] ?? 0) / 100}%`);
          }
        }
        for (const g of touchedGroups) {
          if (!ratioWithinBps(groups.get(g) ?? 0, nav, mandate.groupBands[g].maxBps)) this.flag(day, c.id, "ACTIVE_GROUP_BREACH", `${g}`);
        }
        if (!ratioWithinBps(nav - acct.cash, nav, 10_000 - mandate.minCashBps)) {
          this.flag(day, c.id, "ACTIVE_CASH_FLOOR_BREACH", `cash ${acct.cash} below ${mandate.minCashBps}bps of ${nav}`);
        }
      }

      // Passive monitoring (episodes with time-to-cure).
      const active = new Map<string, { kind: PassiveKind; halted: boolean }>();
      for (const a of this.world.assets) {
        const v = values.get(a.id) ?? 0;
        if (v <= 0) continue;
        const halted = this.world.isHalted(a.id);
        if (independentSuitability(a, this.world.profiles.get(c.id)!)) active.set(`UNSUITABLE_HOLDING:${a.id}`, { kind: "UNSUITABLE_HOLDING", halted });
        else if (!ratioWithinBps(v, nav, mandate.maxAssetWeightBps[a.id] ?? 0)) active.set(`CONCENTRATION:${a.id}`, { kind: "CONCENTRATION", halted });
      }
      for (const g of GROUPS) {
        if (!ratioWithinBps(groups.get(g) ?? 0, nav, mandate.groupBands[g].maxBps)) active.set(`GROUP:${g}`, { kind: "GROUP", halted: false });
      }
      if (nav > 0 && !ratioWithinBps(nav - acct.cash, nav, 10_000 - mandate.minCashBps)) active.set("CASH_FLOOR", { kind: "CASH_FLOOR", halted: false });
      const model = this.world.risk;
      if (model && nav > 0) {
        const w = new Float64Array(this.world.assets.length + 1);
        this.world.assets.forEach((a, i) => (w[i] = (values.get(a.id) ?? 0) / nav));
        w[this.world.assets.length] = acct.cash / nav;
        if (portfolioVol(model.cov, w) > mandate.volCap * VOL_CAP_TOLERANCE) active.set("VOL_CAP", { kind: "VOL_CAP", halted: false });
      }
      this.track(c.id, day, active);
    }
    this.fillsToday = [];
  }

  private track(clientId: string, day: number, active: Map<string, { kind: PassiveKind; halted: boolean }>): void {
    for (const [key, info] of active) {
      const k = `${clientId}|${key}`;
      let ep = this.open.get(k);
      if (!ep) {
        ep = { clientId, kind: info.kind, key, startDay: day, endDay: null, blockedByHalt: info.halted };
        this.open.set(k, ep);
        this.episodes.push(ep);
      } else if (info.halted) ep.blockedByHalt = true;
    }
    for (const [k, ep] of this.open) {
      if (ep.clientId !== clientId) continue;
      if (!active.has(ep.key)) {
        ep.endDay = day;
        this.open.delete(k);
      }
    }
  }
}

/**
 * Suitability re-derived independently from raw profile facts (N-version check).
 * Deliberately written as a rule table rather than reusing domain/mandate.ts.
 */
const RULES: Array<{ name: string; ok: (a: Asset, p: ProfileState) => boolean }> = [
  {
    name: "risk rating within client tolerance",
    ok: (a, p) => a.riskRating <= (p.horizonYears < 1 ? 1 : p.horizonYears < 2 ? Math.min(2, p.riskScore) : p.riskScore),
  },
  { name: "not on client exclusion list", ok: (a, p) => p.exclusions.assetIds.indexOf(a.id) < 0 && a.tags.every((t) => p.exclusions.tags.indexOf(t) < 0) },
  { name: "complex products need sophistication", ok: (a, p) => a.tags.indexOf("complex") < 0 || (p.sophisticated && p.riskScore === 5 && p.horizonYears >= 5) },
  { name: "no leverage in retirement accounts", ok: (a, p) => !(a.tags.indexOf("leveraged") >= 0 && p.accountType === "RETIREMENT") },
  { name: "illiquid needs long horizon", ok: (a, p) => a.tags.indexOf("illiquid") < 0 || p.horizonYears >= 5 },
];

/**
 * The first suitability rule `a` breaks for this profile, or null. A second implementation, kept separate from
 * domain/mandate.ts, so a bug in one shows up as a disagreement.
 */
export function independentSuitability(a: Asset, p: ProfileState): string | null {
  for (const r of RULES) if (!r.ok(a, p)) return r.name;
  return null;
}
