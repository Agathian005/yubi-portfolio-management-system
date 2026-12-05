import type { ComplianceStatsDTO } from "../../contracts/api";
import type { Bus } from "../core/bus";
import { portfolioVol } from "../core/linalg";
import { capFromBps, ceilFromBps, notional, ratioWithinBps, type Cents, type MilliShares } from "../core/money";
import { groupOf, groupValues } from "../domain/mandate";
import type { Approval, ComplianceDecision, Group, Mandate, Order, OrderBatch, RejectReason } from "../domain/types";
import { FIRM_PARTICIPATION_CAP, ORDER_PARTICIPATION_CAP, quote } from "../market/costs";
import { weightsOf } from "../sim/portfolio";
import type { World } from "../sim/world";

/** Per-client per-day budget for transaction costs, as a fraction of opening NAV. */
export const DAILY_COST_HEADROOM_BPS = 100;
const MAX_ORDER_QTY = 1e12;
const MIN_NOTIONAL_CENTS = 100;
/** Decisions on batches with no valid credential are attributed to this principal. */
export const UNAUTHENTICATED = "unauthenticated";

interface ClientDay {
  /** Conservative NAV lower bound for the rest of the day: open − withdrawals − cost headroom. */
  navFloor: Cents;
  /** NAV upper bound after withdrawals (used for the cash floor). */
  navCeil: Cents;
  costHeadroom: Cents;
  costUsed: Cents;
}

interface Shadow {
  cash: Cents;
  qty: Map<string, MilliShares>;
  costUsed: Cents;
}

interface Verdict {
  approvedQty: MilliShares;
  reasons: RejectReason[];
  detail?: string;
}

/** Counters of compliance decisions; the same shape the API reports. */
export type ComplianceStats = ComplianceStatsDTO;

/**
 * Pre-trade compliance gate. Nothing reaches execution without an Approval
 * minted here; approvals are unforgeable (object identity in a private WeakSet)
 * and single-use.
 *
 * Every hard limit is evaluated in exact integer arithmetic against a shadow
 * copy of the account, processing sells before buys. Limits are attributed to
 * the traded instrument: a buy may not create or worsen a concentration, group,
 * cash-floor or liquidity breach; a sell may not short or exceed liquidity. The
 * batch as a whole may not push ex-ante volatility above the cap unless it
 * reduces it (cure path).
 */
export class ComplianceAgent {
  /** Credential object → the principal it was issued to. */
  private readonly credentials = new WeakMap<object, string>();
  private readonly minted = new WeakSet<Approval>();
  private readonly consumed = new WeakSet<Approval>();
  private readonly seenOrderIds = new Set<string>();
  private firmDay = -1;
  private readonly firmUsage = new Map<string, MilliShares>();
  private readonly clientDays = new Map<string, ClientDay>();
  readonly log: ComplianceDecision[] = [];
  readonly stats: ComplianceStats = {
    decisions: 0,
    approved: 0,
    resized: 0,
    rejected: 0,
    byReason: {},
    bySource: {},
    volTierFallbacks: 0,
    mandatoryOverrides: 0,
  };
  constructor(
    private readonly world: World,
    private readonly bus: Bus,
  ) {
    bus.subscribe("batch.proposed", (b) => this.review(b));
  }

  /**
   * Mint a submitter credential. Orders sent with it are attributed to `name`; orders without one are reviewed
   * but never approved.
   */
  issueCredential(name: string): object {
    const c = Object.freeze({ name });
    this.credentials.set(c, name);
    return c;
  }

  /** True if compliance minted this approval (it may already have been used). */
  isGenuine(a: Approval): boolean {
    return this.minted.has(a);
  }

  /** Marks an approval as used; returns false if forged or already consumed. */
  consume(a: Approval): boolean {
    if (!this.minted.has(a) || this.consumed.has(a)) return false;
    this.consumed.add(a);
    return true;
  }

  private rollDay(): void {
    if (this.firmDay !== this.world.day) {
      this.firmDay = this.world.day;
      this.firmUsage.clear();
      this.clientDays.clear();
    }
  }

  private clientDay(clientId: string): ClientDay {
    let cd = this.clientDays.get(clientId);
    if (!cd) {
      const navOpen = this.world.nav(clientId);
      const reserved = this.world.reserved.get(clientId) ?? 0;
      const costHeadroom = Math.max(0, capFromBps(navOpen, DAILY_COST_HEADROOM_BPS));
      cd = {
        navFloor: navOpen - reserved - costHeadroom,
        navCeil: Math.max(0, navOpen - reserved),
        costHeadroom,
        costUsed: 0,
      };
      this.clientDays.set(clientId, cd);
    }
    return cd;
  }

  /**
   * Review one batch and publish a decision for every order in it, plus an approval for each order cleared to
   * trade. Sells are checked first so buys can use their proceeds; each buy is resized to the largest quantity
   * that keeps every limit.
   */
  review(batch: OrderBatch): void {
    this.rollDay();
    // Keyed by order object identity, never by orderId: a batch may (maliciously)
    // repeat an id, and the duplicate must not inherit the original's verdict.
    const decisions = new Map<unknown, Verdict>();
    const orders: Order[] = Array.isArray(batch.orders) ? batch.orders : [];
    // Who sent the batch comes from the credential, never from the batch's own `source` claim.
    const principal = batch.credential !== undefined ? this.credentials.get(batch.credential) : undefined;
    const entitled = principal !== undefined;
    const mandate = this.world.mandates.get(batch.clientId);
    const acct = this.world.accounts.get(batch.clientId);

    const candidates: Order[] = [];
    for (const o of orders) {
      const reason = this.structural(o, batch, entitled, !!mandate && !!acct);
      if (typeof o?.orderId === "string") this.seenOrderIds.add(o.orderId);
      if (reason) decisions.set(o, { approvedQty: 0, reasons: [reason] });
      else candidates.push(o);
    }

    if (candidates.length > 0 && mandate && acct) {
      const sells = candidates.filter((o) => o.side === "SELL");
      const buys = candidates.filter((o) => o.side === "BUY");
      const ordered = [...sells, ...buys];
      const cd = this.clientDay(batch.clientId);
      const before = this.shadowFromAccount(batch.clientId, cd);
      const preVol = this.volOf(before, batch.clientId);

      // If the batch would push volatility over the cap, fall back to its sells,
      // then to the sells that cure a breach the account is in right now. Which
      // sells cure is worked out from the account, not from the order's label.
      const tiers = [ordered, sells, sells.filter((o) => this.curesBreach(o, before, mandate, cd))];
      let chosen: { verdicts: Map<Order, Verdict>; usage: Map<string, MilliShares>; shadow: Shadow } | null = null;
      let chosenTier = 0;
      for (let t = 0; t < tiers.length; t++) {
        const attempt = this.simulate(tiers[t]!, batch.clientId, mandate, cd);
        const postVol = this.volOf(attempt.shadow, batch.clientId);
        const volOk = postVol === null || preVol === null || postVol <= mandate.volCap + 1e-9 || postVol <= preVol + 1e-9;
        if (volOk || t === tiers.length - 1) {
          chosen = attempt;
          chosenTier = t;
          if (!volOk) this.stats.mandatoryOverrides++;
          break;
        }
      }
      if (chosenTier > 0) this.stats.volTierFallbacks++;
      for (const o of ordered) {
        const v = chosen!.verdicts.get(o);
        if (v) decisions.set(o, v);
        else decisions.set(o, { approvedQty: 0, reasons: ["VOL_CAP"], detail: `batch would raise ex-ante vol above ${(mandate.volCap * 100).toFixed(1)}% cap` });
      }
      for (const [asset, q] of chosen!.usage) this.firmUsage.set(asset, q);
      cd.costUsed = chosen!.shadow.costUsed;
    }

    // Publish decisions, then approvals (sells first: same order as the shadow simulation).
    const approvals: Approval[] = [];
    const sorted = [...orders].sort((a, b) => (a?.side === b?.side ? 0 : a?.side === "SELL" ? -1 : 1));
    for (const o of sorted) {
      const v = decisions.get(o) ?? { approvedQty: 0, reasons: ["MALFORMED" as RejectReason] };
      const requested = Number.isSafeInteger(o?.qty) ? o.qty : 0;
      const outcome: ComplianceDecision["outcome"] = v.approvedQty <= 0 ? "REJECTED" : v.approvedQty < requested ? "RESIZED" : "APPROVED";
      const d: ComplianceDecision = {
        orderId: String(o?.orderId ?? "<missing>"),
        batchId: String(batch.batchId),
        clientId: String(batch.clientId),
        assetId: String(o?.assetId ?? "<missing>"),
        side: o?.side === "SELL" ? "SELL" : "BUY",
        day: this.world.day,
        source: principal ?? UNAUTHENTICATED,
        intent: o?.intent ?? "REBALANCE",
        requestedQty: requested,
        approvedQty: Math.max(0, v.approvedQty),
        outcome,
        reasons: v.reasons,
        ...(v.detail ? { detail: v.detail } : {}),
      };
      this.record(d);
      this.bus.publish("order.decision", d);
      if (v.approvedQty > 0) {
        const approval: Approval = Object.freeze({ order: Object.freeze({ ...o }), approvedQty: v.approvedQty });
        this.minted.add(approval);
        approvals.push(approval);
      }
    }
    for (const a of approvals) this.bus.publish("order.approved", a);
  }

  private structural(o: Order, batch: OrderBatch, entitled: boolean, clientKnown: boolean): RejectReason | null {
    if (!o || typeof o !== "object") return "MALFORMED";
    if (!entitled) return "UNAUTHORIZED";
    if (typeof o.orderId !== "string" || o.orderId.length === 0 || o.orderId.length > 64) return "MALFORMED";
    if (this.seenOrderIds.has(o.orderId)) return "DUPLICATE_ORDER";
    if (o.side !== "BUY" && o.side !== "SELL") return "MALFORMED";
    if (!Number.isSafeInteger(o.qty) || o.qty <= 0 || o.qty > MAX_ORDER_QTY) return "MALFORMED";
    if (o.clientId !== batch.clientId) return "MALFORMED";
    if (!clientKnown) return "UNKNOWN_CLIENT";
    if (!this.world.asset(o.assetId)) return "UNKNOWN_ASSET";
    if (o.day !== this.world.day || batch.day !== this.world.day) return "STALE_ORDER";
    if (this.world.isHalted(o.assetId)) return "HALTED";
    const opposite = batch.orders.some((x) => x !== o && x?.assetId === o.assetId && x?.side !== o.side);
    if (opposite) return "SELF_CROSS";
    return null;
  }

  private shadowFromAccount(clientId: string, cd: ClientDay): Shadow {
    const acct = this.world.accounts.get(clientId)!;
    return { cash: acct.cash, qty: new Map(acct.positions()), costUsed: cd.costUsed };
  }

  /** Ex-ante vol of the post-withdrawal portfolio; null if undefined (empty account / no model). */
  private volOf(s: Shadow, clientId: string): number | null {
    const model = this.world.risk;
    if (!model) return null;
    const { investable, weights } = weightsOf(this.world, s.cash, (id) => s.qty.get(id) ?? 0, this.world.reserved.get(clientId) ?? 0);
    return investable > 0 ? portfolioVol(model.cov, weights) : null;
  }

  private shadowValue(s: Shadow, assetId: string): Cents {
    return notional(s.qty.get(assetId) ?? 0, this.world.mark(assetId), "floor");
  }

  private cashFloor(clientId: string, mandate: Mandate, cd: ClientDay): Cents {
    return (this.world.reserved.get(clientId) ?? 0) + ceilFromBps(cd.navCeil, mandate.minCashBps);
  }

  /** A sell cures a breach if the account is short of cash, or the asset is ineligible, over its cap, or in a group over its cap. */
  private curesBreach(o: Order, s: Shadow, mandate: Mandate, cd: ClientDay): boolean {
    if (o.side !== "SELL") return false;
    if (!mandate.eligible[o.assetId]) return true;
    if (s.cash < this.cashFloor(o.clientId, mandate, cd)) return true;
    if (!ratioWithinBps(this.shadowValue(s, o.assetId), cd.navFloor, mandate.maxAssetWeightBps[o.assetId] ?? 0)) return true;
    const g = groupOf(this.world.asset(o.assetId)!);
    const groupValue = groupValues(this.world.assets, (id) => this.shadowValue(s, id))[g];
    return !ratioWithinBps(groupValue, cd.navFloor, mandate.groupBands[g].maxBps);
  }

  private orderCost(o: Order, q: MilliShares): { cost: Cents; cashDelta: Cents } {
    const a = this.world.asset(o.assetId)!;
    const mark = this.world.mark(o.assetId);
    const qt = quote(o.side, q, mark, a.halfSpreadBps, this.world.adv(o.assetId));
    const atMark = notional(q, mark, "floor");
    // +1 cent covers the floor() on position valuation (value(h+q) vs value(h)+value(q)).
    const cost = o.side === "BUY" ? -qt.cashDeltaCents - atMark + 1 : atMark - qt.cashDeltaCents + 1;
    return { cost: Math.max(0, cost), cashDelta: qt.cashDeltaCents };
  }

  private simulate(orders: Order[], clientId: string, mandate: Mandate, cd: ClientDay) {
    const shadow = this.shadowFromAccount(clientId, cd);
    const usage = new Map(this.firmUsage);
    const verdicts = new Map<Order, Verdict>();
    const cashFloor = this.cashFloor(clientId, mandate, cd);
    // Running per-group totals, updated as each order is committed to the shadow.
    const groupTotals: Record<Group, Cents> = groupValues(this.world.assets, (id) => this.shadowValue(shadow, id));

    for (const o of orders) {
      const adv = this.world.adv(o.assetId);
      const orderCap = Math.floor(adv * ORDER_PARTICIPATION_CAP);
      const firmLeft = Math.max(0, Math.floor(adv * FIRM_PARTICIPATION_CAP) - (usage.get(o.assetId) ?? 0));
      const liqCap = Math.min(orderCap, firmLeft);
      const held = shadow.qty.get(o.assetId) ?? 0;

      const checks = (q: MilliShares): RejectReason[] => {
        const r: RejectReason[] = [];
        if (q > liqCap) r.push("LIQUIDITY");
        const { cost, cashDelta } = this.orderCost(o, q);
        if (shadow.costUsed + cost > cd.costHeadroom) r.push("COST_BUDGET");
        if (o.side === "SELL") {
          if (q > held) r.push("SHORT_SELL");
          return r;
        }
        if (shadow.cash + cashDelta < cashFloor) r.push("INSUFFICIENT_CASH");
        const asset = this.world.asset(o.assetId)!;
        const mark = this.world.mark(o.assetId);
        const after = notional(held + q, mark, "floor");
        if (cd.navFloor <= 0 || !ratioWithinBps(after, cd.navFloor, mandate.maxAssetWeightBps[o.assetId] ?? 0)) r.push("CONCENTRATION");
        const g = groupOf(asset);
        const gAfter = groupTotals[g] - notional(held, mark, "floor") + after;
        if (cd.navFloor <= 0 || !ratioWithinBps(gAfter, cd.navFloor, mandate.groupBands[g].maxBps)) r.push("GROUP_LIMIT");
        return r;
      };

      if (o.side === "BUY") {
        if (mandate.buyFrozen) {
          verdicts.set(o, { approvedQty: 0, reasons: ["KYC_FROZEN"], detail: mandate.buyFrozenReason ?? "buys frozen" });
          continue;
        }
        if (!mandate.eligible[o.assetId]) {
          verdicts.set(o, { approvedQty: 0, reasons: ["UNSUITABLE_ASSET"], detail: mandate.ineligibleReason[o.assetId] ?? "not eligible" });
          continue;
        }
      } else if (held <= 0) {
        verdicts.set(o, { approvedQty: 0, reasons: ["SHORT_SELL"], detail: "no position to sell" });
        continue;
      }

      const fullReasons = checks(o.qty);
      let q = o.qty;
      if (fullReasons.length > 0) {
        // Every check is monotone in q (more quantity is never "more compliant"),
        // so the largest compliant size is found exactly by binary search.
        let lo = 0;
        let hi = o.side === "SELL" ? Math.min(o.qty, held) : o.qty;
        while (lo < hi) {
          const mid = lo + Math.ceil((hi - lo) / 2);
          if (checks(mid).length === 0) lo = mid;
          else hi = mid - 1;
        }
        q = lo;
      }
      const markNotional = notional(q, this.world.mark(o.assetId), "floor");
      if (q <= 0 || (q < o.qty && markNotional < MIN_NOTIONAL_CENTS && !(o.side === "SELL" && q === held))) {
        verdicts.set(o, { approvedQty: 0, reasons: fullReasons.length ? fullReasons : ["BELOW_MIN_SIZE"] });
        continue;
      }
      const { cost, cashDelta } = this.orderCost(o, q);
      shadow.cash += cashDelta;
      shadow.costUsed += cost;
      const nextQty = o.side === "BUY" ? held + q : held - q;
      const mark = this.world.mark(o.assetId);
      groupTotals[groupOf(this.world.asset(o.assetId)!)] += notional(nextQty, mark, "floor") - notional(held, mark, "floor");
      if (nextQty === 0) shadow.qty.delete(o.assetId);
      else shadow.qty.set(o.assetId, nextQty);
      usage.set(o.assetId, (usage.get(o.assetId) ?? 0) + q);
      verdicts.set(o, { approvedQty: q, reasons: q < o.qty ? fullReasons : [] });
    }
    return { verdicts, usage, shadow };
  }

  private record(d: ComplianceDecision): void {
    const outcome = ({ APPROVED: "approved", RESIZED: "resized", REJECTED: "rejected" } as const)[d.outcome];
    this.stats.decisions++;
    this.stats[outcome]++;
    (this.stats.bySource[d.source] ??= { approved: 0, resized: 0, rejected: 0 })[outcome]++;
    for (const r of d.reasons) this.stats.byReason[r] = (this.stats.byReason[r] ?? 0) + 1;
    this.log.push(d);
  }
}
