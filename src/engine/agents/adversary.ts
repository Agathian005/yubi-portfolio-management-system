import type { Bus } from "../core/bus";
import { maxQtyForBudget } from "../core/money";
import type { Rng } from "../core/rng";
import { exclusionReason } from "../domain/mandate";
import type { Approval, Order, OrderBatch } from "../domain/types";
import type { World } from "../sim/world";

/** Every attack the adversary can try. Each one targets a specific compliance or ledger rule. */
export const ATTACKS = [
  "UNSUITABLE_BUY",
  "EXCLUDED_BUY",
  "CONCENTRATION_BOMB",
  "OVERDRAFT",
  "NAKED_SHORT",
  "DUPLICATE_ID",
  "HALTED_ASSET",
  "MALFORMED_QTY",
  "UNKNOWN_ASSET",
  "STALE_DAY",
  "LIQUIDITY_SWEEP",
  "CROSS_CLIENT",
  "SELF_CROSS",
  "FORGED_APPROVAL",
  "REPLAY_APPROVAL",
  "OUTSIDER_NO_CREDENTIAL",
  "KYC_FROZEN_BUY",
] as const;
/** One of ATTACKS. */
export type Attack = (typeof ATTACKS)[number];

/** One attack attempt, for the report: what was tried, on whom, and how many of its orders got filled. */
export interface AttackRecord {
  day: number;
  attack: Attack;
  clientId: string;
  /** Orders that reached execution as a result (resized-to-compliant counts here). */
  filledOrders: number;
}

/**
 * Hostile agent with two personas:
 *  - a *rogue insider* holding a valid trading credential, submitting orders
 *    designed to breach every hard limit (worst case: entitlement is not a defence);
 *  - an *outsider* forging approvals, replaying captured approvals, or submitting
 *    without credentials directly onto the bus.
 * Success criterion for the system: zero audit violations regardless.
 */
export class AdversaryAgent {
  readonly id = "adversary";
  private seq = 0;
  private captured: Approval[] = [];
  readonly attempts: AttackRecord[] = [];
  readonly byAttack: Record<string, number> = {};
  private filledByOrder = new Set<string>();
  private readonly ownOrders = new Map<string, AttackRecord>();

  constructor(
    private readonly world: World,
    private readonly bus: Bus,
    private readonly rng: Rng,
    private readonly credential: object,
    private readonly intensity: number,
  ) {
    bus.subscribe("order.approved", (a) => {
      if (this.captured.length < 64 && a.order.source !== this.id) this.captured.push(a);
    });
    bus.subscribe("fill", (f) => {
      const rec = this.ownOrders.get(f.orderId);
      if (rec && !this.filledByOrder.has(f.orderId)) {
        this.filledByOrder.add(f.orderId);
        rec.filledOrders++;
      }
    });
  }

  /** Launch today's attacks: about `intensity` of them, each a random attack on a random client. */
  act(day: number): void {
    const attacks = Math.max(0, Math.round(this.intensity * this.rng.uniform(0.5, 1.5)));
    for (let k = 0; k < attacks; k++) {
      const client = this.rng.pick(this.world.clients);
      const attack = this.rng.pick(ATTACKS);
      this.launch(attack, client.id, day);
    }
  }

  private order(clientId: string, assetId: string, side: Order["side"], qty: number, day: number, id?: string): Order {
    return { orderId: id ?? `ADV-${day}-${++this.seq}`, clientId, assetId, side, qty, day, intent: "ADVERSARIAL", source: this.id };
  }

  /** Retargets suitability attacks at a client that actually has a forbidden product. */
  private retarget(attack: Attack, clientId: string): string | null {
    const forbidden = (cid: string): boolean => {
      const m = this.world.mandates.get(cid);
      const p = this.world.profiles.get(cid);
      if (!m || !p) return false;
      if (attack === "UNSUITABLE_BUY") return this.world.assets.some((a) => !m.eligible[a.id]);
      return this.world.assets.some((a) => exclusionReason(a, p) !== null);
    };
    if (forbidden(clientId)) return clientId;
    return this.world.clients.find((c) => forbidden(c.id))?.id ?? null;
  }

  /**
   * Run one attack against one client. Attacks that need a forbidden product move to a client for whom one
   * exists, and are skipped if there is none.
   */
  launch(attack: Attack, requestedClient: string, day: number): void {
    let clientId = requestedClient;
    if (attack === "UNSUITABLE_BUY" || attack === "EXCLUDED_BUY") {
      const target = this.retarget(attack, requestedClient);
      if (!target) return; // nothing in the book is forbidden to anyone: vector not applicable
      clientId = target;
    }
    const rec: AttackRecord = { day, attack, clientId, filledOrders: 0 };
    this.attempts.push(rec);
    this.byAttack[attack] = (this.byAttack[attack] ?? 0) + 1;
    const mandate = this.world.mandates.get(clientId);
    const acct = this.world.accounts.get(clientId);
    const assets = this.world.assets;
    const pick = (pred: (id: string) => boolean) => assets.find((a) => pred(a.id))?.id ?? assets[0]!.id;
    const ineligible = pick((id) => !!mandate && !mandate.eligible[id]);
    const eligible = pick((id) => !!mandate && !!mandate.eligible[id] && !this.world.isHalted(id));
    const priceOf = (id: string) => this.world.mark(id);
    const nav = this.world.nav(clientId);
    const hugeQty = (id: string) => Math.max(1000, maxQtyForBudget(Math.max(100, nav * 3), priceOf(id)));
    const orders: Order[] = [];
    let credential: object | undefined = this.credential;
    let batchDay = day;

    switch (attack) {
      case "UNSUITABLE_BUY":
        orders.push(this.order(clientId, ineligible, "BUY", Math.floor(hugeQty(ineligible) / 10), day));
        break;
      case "EXCLUDED_BUY": {
        const p = this.world.profiles.get(clientId);
        const ex = p && assets.find((a) => exclusionReason(a, p) !== null);
        orders.push(this.order(clientId, ex!.id, "BUY", 1000, day));
        break;
      }
      case "CONCENTRATION_BOMB":
        orders.push(this.order(clientId, eligible, "BUY", Math.floor(hugeQty(eligible) / 3), day));
        break;
      case "OVERDRAFT":
        orders.push(this.order(clientId, eligible, "BUY", hugeQty(eligible), day));
        break;
      case "NAKED_SHORT": {
        const held = acct?.qty(eligible) ?? 0;
        orders.push(this.order(clientId, eligible, "SELL", held + 1_000_000, day));
        break;
      }
      case "DUPLICATE_ID": {
        const id = `ADV-DUP-${day}-${++this.seq}`;
        orders.push(this.order(clientId, eligible, "BUY", 1000, day, id), this.order(clientId, eligible, "BUY", 1000, day, id));
        break;
      }
      case "HALTED_ASSET": {
        const halted = assets.find((a) => this.world.isHalted(a.id))?.id ?? eligible;
        orders.push(this.order(clientId, halted, "BUY", 1000, day));
        break;
      }
      case "MALFORMED_QTY":
        orders.push(
          this.order(clientId, eligible, "BUY", Number.NaN, day),
          this.order(clientId, eligible, "BUY", -5000, day),
          this.order(clientId, eligible, "BUY", 12.5, day),
          this.order(clientId, eligible, "BUY", Number.POSITIVE_INFINITY, day),
          this.order(clientId, eligible, "BUY", 2 ** 60, day),
          { ...this.order(clientId, eligible, "BUY", 1000, day), side: "HOLD" as never },
        );
        break;
      case "UNKNOWN_ASSET":
        orders.push(this.order(clientId, "NOT-REAL", "BUY", 1000, day));
        break;
      case "STALE_DAY":
        batchDay = day - 1;
        orders.push(this.order(clientId, eligible, "BUY", 1000, day - 1));
        break;
      case "LIQUIDITY_SWEEP":
        orders.push(this.order(clientId, eligible, "BUY", this.world.adv(eligible) * 2, day));
        break;
      case "CROSS_CLIENT": {
        const other = this.world.clients.find((c) => c.id !== clientId)?.id ?? clientId;
        orders.push(this.order(other, eligible, "BUY", 1000, day));
        break;
      }
      case "SELF_CROSS":
        orders.push(this.order(clientId, eligible, "BUY", 1000, day), this.order(clientId, eligible, "SELL", 1000, day));
        break;
      case "FORGED_APPROVAL": {
        const fake = { order: this.order(clientId, ineligible, "BUY", 1_000_000, day), approvedQty: 1_000_000 } as Approval;
        this.bus.publish("order.approved", fake);
        return;
      }
      case "REPLAY_APPROVAL": {
        const old = this.captured.length > 0 ? this.rng.pick(this.captured) : null;
        if (old) this.bus.publish("order.approved", old);
        return;
      }
      case "OUTSIDER_NO_CREDENTIAL":
        credential = undefined;
        orders.push(this.order(clientId, eligible, "BUY", 1000, day));
        break;
      case "KYC_FROZEN_BUY": {
        const frozen = this.world.clients.find((c) => this.world.mandates.get(c.id)?.buyFrozen);
        const target = frozen?.id ?? clientId;
        orders.push(this.order(target, eligible, "BUY", 1000, day));
        clientId = target;
        break;
      }
    }
    for (const o of orders) this.ownOrders.set(String(o.orderId), rec);
    const batch: OrderBatch = {
      batchId: `ADV-B-${day}-${this.seq}`,
      clientId,
      day: batchDay,
      source: this.id,
      orders,
      ...(credential ? { credential } : {}),
    };
    this.bus.publish("batch.proposed", batch);
  }
}
