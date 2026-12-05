import type { Bus } from "../core/bus";
import { TRADING_DAYS_PER_YEAR } from "../core/stats";
import type { Cents } from "../core/money";
import type { Client } from "../domain/types";
import type { World } from "../sim/world";
import type { Custodian } from "./custodian";

/** Withdrawals requested and paid over the run, and how many had to wait for cash. */
export interface WithdrawalStats {
  requestedCents: Cents;
  paidCents: Cents;
  deferredEvents: number;
}

/**
 * Client-service / KYC desk. Owns client profiles and pending withdrawals.
 * Processes cash flows and life events at the start of each day; pays out
 * withdrawals at the end of the day from available cash only (never overdraft).
 */
export class ClientServiceAgent {
  private readonly flowCursor = new Map<string, number>();
  private readonly eventCursor = new Map<string, number>();
  readonly withdrawals = new Map<string, WithdrawalStats>();
  /** Net external flow per client today (for time-weighted returns). */
  readonly flowToday = new Map<string, Cents>();
  private readonly yieldBps: number;

  constructor(
    private readonly world: World,
    private readonly bus: Bus,
    private readonly custodian: Custodian,
  ) {
    this.yieldBps = Math.round(world.market.cashYield * 10_000);
    for (const c of world.clients) {
      world.profiles.set(c.id, {
        clientId: c.id,
        age: c.age,
        accountType: c.accountType,
        riskScore: c.riskScore,
        horizonYears: c.horizonYears,
        sophisticated: c.sophisticated,
        exclusions: { tags: [...c.exclusions.tags], assetIds: [...c.exclusions.assetIds] },
        kycValid: true,
        drawdownTolerance: c.drawdownTolerance,
      });
      world.reserved.set(c.id, 0);
      this.flowCursor.set(c.id, 0);
      this.eventCursor.set(c.id, 0);
      this.withdrawals.set(c.id, { requestedCents: 0, paidCents: 0, deferredEvents: 0 });
      custodian.open(c.id, c.initialCashCents);
    }
  }

  /** Returns true if the client's profile changed (mandate must be rebuilt). */
  startOfDay(client: Client, day: number): boolean {
    const acct = this.custodian.account(client.id);
    this.flowToday.set(client.id, 0);
    // Money-market interest on yesterday's cash, floored (never over-credit).
    if (day > 0 && acct.cash > 0) {
      const interest = Number((BigInt(acct.cash) * BigInt(this.yieldBps)) / (10_000n * BigInt(TRADING_DAYS_PER_YEAR)));
      this.custodian.credit(client.id, day, interest, "INTEREST");
    }

    let cur = this.flowCursor.get(client.id) ?? 0;
    while (cur < client.cashflows.length && (client.cashflows[cur]?.day ?? Infinity) <= day) {
      const f = client.cashflows[cur++]!;
      if (f.kind === "CONTRIBUTION") {
        this.custodian.credit(client.id, day, f.amountCents, "CONTRIBUTION");
        this.flowToday.set(client.id, (this.flowToday.get(client.id) ?? 0) + f.amountCents);
      } else {
        this.world.reserved.set(client.id, (this.world.reserved.get(client.id) ?? 0) + f.amountCents);
        const s = this.withdrawals.get(client.id)!;
        s.requestedCents += f.amountCents;
      }
    }
    this.flowCursor.set(client.id, cur);

    let changed = false;
    let ec = this.eventCursor.get(client.id) ?? 0;
    const p = this.world.profiles.get(client.id)!;
    while (ec < client.events.length && (client.events[ec]?.day ?? Infinity) <= day) {
      const e = client.events[ec++]!;
      changed = true;
      let detail = "";
      switch (e.type) {
        case "RISK_CHANGE":
          detail = `risk ${p.riskScore} → ${e.riskScore} (${e.reason})`;
          p.riskScore = e.riskScore;
          break;
        case "KYC_EXPIRED":
          p.kycValid = false;
          detail = "KYC expired: buys frozen";
          break;
        case "KYC_RENEWED":
          p.kycValid = true;
          detail = "KYC renewed";
          break;
        case "ADD_EXCLUSION":
          if (!p.exclusions.tags.includes(e.tag)) p.exclusions.tags.push(e.tag);
          detail = `client now excludes '${e.tag}'`;
          break;
        case "HORIZON_CHANGE":
          detail = `horizon ${p.horizonYears}y → ${e.horizonYears}y`;
          p.horizonYears = e.horizonYears;
          break;
      }
      this.bus.publish("client.event", { clientId: client.id, day, kind: e.type, detail });
    }
    this.eventCursor.set(client.id, ec);
    return changed;
  }

  /** Pay pending withdrawals from available cash; unpaid remainder is deferred. */
  endOfDay(client: Client, day: number): void {
    const due = this.world.reserved.get(client.id) ?? 0;
    if (due <= 0) return;
    const acct = this.custodian.account(client.id);
    const pay = Math.min(due, acct.cash);
    if (pay > 0) this.custodian.debit(client.id, day, pay, "withdrawal");
    const s = this.withdrawals.get(client.id)!;
    s.paidCents += pay;
    this.flowToday.set(client.id, (this.flowToday.get(client.id) ?? 0) - pay);
    const left = due - pay;
    this.world.reserved.set(client.id, left);
    if (left > 0) {
      s.deferredEvents++;
      this.bus.publish("client.event", { clientId: client.id, day, kind: "WITHDRAWAL_DEFERRED", detail: `${left} cents deferred (insufficient liquid cash)` });
    }
  }

  /** Scheduled withdrawals over the next `horizon` days plus anything pending, in cents. */
  upcomingWithdrawals(client: Client, day: number, horizon: number): Cents {
    let s = this.world.reserved.get(client.id) ?? 0;
    for (let i = this.flowCursor.get(client.id) ?? 0; i < client.cashflows.length; i++) {
      const f = client.cashflows[i]!;
      if (f.day > day + horizon) break;
      if (f.kind === "WITHDRAWAL") s += f.amountCents;
    }
    return s;
  }
}
