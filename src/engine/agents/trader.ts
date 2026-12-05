import type { Bus } from "../core/bus";
import { ceilFromBps, maxQtyForBudget, MILLI_PER_SHARE, notional, ratioWithinBps } from "../core/money";
import { groupOf, groupValues } from "../domain/mandate";
import { GROUPS, type Client, type Mandate, type Order, type OrderBatch, type OrderIntent } from "../domain/types";
import { COMMISSION_BPS, ORDER_PARTICIPATION_CAP } from "../market/costs";
import type { World } from "../sim/world";
import type { TargetDecision } from "./portfolio-manager";

/** No order is worth placing below $50. */
const MIN_TRADE_CENTS = 5_000;
/** Discretionary rebalance trades smaller than 0.25% of NAV are not worth their cost. */
const MIN_TRADE_FRACTION = 0.0025;
/** Expected market impact used to size buys inside their budget. */
const EST_IMPACT_BPS = 15;

const INTENT_RANK: Record<OrderIntent, number> = {
  LIQUIDATE_UNSUITABLE: 0,
  CURE_BREACH: 1,
  RAISE_CASH: 2,
  REBALANCE: 3,
  ADVERSARIAL: 4,
};

/**
 * Converts target weights into a netted, lot-rounded order batch: sells first
 * (mandatory liquidations, then cures, then cash raising, then rebalancing),
 * then buys sized against a cost-inclusive budget. One side per asset per day.
 */
export class TraderAgent {
  readonly id = "trader";
  private seq = 0;

  constructor(
    private readonly world: World,
    private readonly bus: Bus,
    private readonly credential: object,
  ) {}

  /**
   * Turn target weights into orders: sells first, then buys funded by cash and sale proceeds, each capped at the
   * order participation limit. Trades too small to matter are skipped, except sells that cure a limit.
   */
  build(client: Client, day: number, mandate: Mandate, decision: TargetDecision): OrderBatch {
    const { view, weights } = decision;
    const n = this.world.assets.length;
    const minTrade = Math.max(MIN_TRADE_CENTS, Math.floor(view.nav * MIN_TRADE_FRACTION));
    const sells: Order[] = [];
    const buys: Array<{ order: Order; gap: number }> = [];
    const acct = this.world.accounts.get(client.id)!;
    // Sells that cure a limit (group cap, cash floor, pending withdrawal) are exempt from
    // the min-trade threshold: a group 0.3% over its cap spread across three assets must
    // still be cured, even if each slice is "too small to bother".
    const needCash = view.cash < view.reserved + ceilFromBps(Math.max(0, view.investable), mandate.minCashBps);
    const groups = groupValues(this.world.assets, (_, i) => view.values[i]!);
    const groupOver = new Set(GROUPS.filter((g) => !ratioWithinBps(groups[g], Math.max(1, view.investable), mandate.groupBands[g].maxBps)));
    // Orders never ask for more than compliance would allow against the asset's daily volume.
    const makeOrder = (assetId: string, side: Order["side"], qty: number, intent: OrderIntent): Order => ({
      orderId: `${client.id}-D${day}-${++this.seq}`,
      clientId: client.id,
      assetId,
      side,
      qty: Math.min(qty, Math.floor(this.world.adv(assetId) * ORDER_PARTICIPATION_CAP)),
      day,
      intent,
      source: this.id,
    });

    for (let i = 0; i < n; i++) {
      const a = this.world.assets[i]!;
      if (this.world.isHalted(a.id)) continue;
      const held = acct.qty(a.id);
      const mark = this.world.mark(a.id);
      const cur = notional(held, mark, "floor");
      const target = Math.max(0, Math.floor(weights[i]! * Math.max(0, view.investable)));
      if (held > 0 && !mandate.eligible[a.id]) {
        sells.push(makeOrder(a.id, "SELL", held, "LIQUIDATE_UNSUITABLE"));
        continue;
      }
      const diff = target - cur;
      if (diff < 0 && held > 0) {
        const overLimit = !ratioWithinBps(cur, Math.max(1, view.investable), mandate.maxAssetWeightBps[a.id] ?? 0) || groupOver.has(groupOf(a));
        const intent: OrderIntent = overLimit ? "CURE_BREACH" : needCash ? "RAISE_CASH" : "REBALANCE";
        if (target < minTrade) sells.push(makeOrder(a.id, "SELL", held, intent));
        else if (-diff >= minTrade || intent !== "REBALANCE") {
          const qty = Math.min(held, Math.ceil((-diff * MILLI_PER_SHARE) / Math.max(1, mark)));
          if (qty > 0) sells.push(makeOrder(a.id, "SELL", qty, intent));
        }
      } else if (diff >= minTrade && !mandate.buyFrozen && mandate.eligible[a.id]) {
        const friction = 1 + (a.halfSpreadBps + EST_IMPACT_BPS + COMMISSION_BPS) / 10_000;
        const qty = maxQtyForBudget(Math.floor(diff / friction), mark);
        if (qty > 0) buys.push({ order: makeOrder(a.id, "BUY", qty, "REBALANCE"), gap: diff });
      }
    }
    sells.sort((x, y) => INTENT_RANK[x.intent] - INTENT_RANK[y.intent]);
    buys.sort((x, y) => y.gap - x.gap);
    return {
      batchId: `B-${client.id}-D${day}`,
      clientId: client.id,
      day,
      source: this.id,
      orders: [...sells, ...buys.map((b) => b.order)].filter((o) => o.qty > 0),
      credential: this.credential,
    };
  }

  /** Send a non-empty batch to compliance over the bus. */
  submit(batch: OrderBatch): void {
    if (batch.orders.length > 0) this.bus.publish("batch.proposed", batch);
  }
}
