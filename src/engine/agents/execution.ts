import type { Bus } from "../core/bus";
import type { Approval, Fill } from "../domain/types";
import { LedgerError } from "../ledger/account";
import { quote } from "../market/costs";
import type { World } from "../sim/world";
import type { ComplianceAgent } from "./compliance";
import type { Custodian } from "./custodian";

/** Fills, refused approvals by reason, and traded and commission totals in cents. */
export interface ExecutionStats {
  fills: number;
  rejected: Record<string, number>;
  grossCents: number;
  commissionCents: number;
}

/**
 * Simulated broker. Consumes only genuine, unused compliance approvals; fills
 * deterministically at the close with spread + square-root impact; settles via
 * the custodian. Idempotent on orderId, so a replayed message can never fill twice.
 */
export class ExecutionAgent {
  private readonly filled = new Set<string>();
  private fillSeq = 0;
  readonly stats: ExecutionStats = { fills: 0, rejected: {}, grossCents: 0, commissionCents: 0 };

  constructor(
    private readonly world: World,
    private readonly bus: Bus,
    private readonly compliance: ComplianceAgent,
    private readonly custodian: Custodian,
  ) {
    bus.subscribe("order.approved", (a) => this.onApproval(a));
  }

  private reject(reason: string): void {
    this.stats.rejected[reason] = (this.stats.rejected[reason] ?? 0) + 1;
  }

  private onApproval(a: Approval): void {
    if (!this.compliance.isGenuine(a)) return this.reject("FORGED_APPROVAL");
    if (!this.compliance.consume(a)) return this.reject("REPLAYED_APPROVAL");
    const o = a.order;
    if (this.filled.has(o.orderId)) return this.reject("DUPLICATE_ORDER");
    if (o.day !== this.world.day) return this.reject("STALE_APPROVAL");
    if (this.world.isHalted(o.assetId)) return this.reject("HALTED");
    const asset = this.world.asset(o.assetId);
    if (!asset) return this.reject("UNKNOWN_ASSET");

    const q = quote(o.side, a.approvedQty, this.world.mark(o.assetId), asset.halfSpreadBps, this.world.adv(o.assetId));
    const fill: Fill = {
      fillId: `F${++this.fillSeq}`,
      orderId: o.orderId,
      clientId: o.clientId,
      assetId: o.assetId,
      side: o.side,
      qty: a.approvedQty,
      execPriceCents: q.execPriceCents,
      grossCents: q.grossCents,
      commissionCents: q.commissionCents,
      day: this.world.day,
      intent: o.intent,
    };
    try {
      this.custodian.settle(fill);
    } catch (e) {
      if (e instanceof LedgerError) return this.reject(`SETTLEMENT_${e.code}`);
      throw e;
    }
    this.filled.add(o.orderId);
    this.stats.fills++;
    this.stats.grossCents += fill.grossCents;
    this.stats.commissionCents += fill.commissionCents;
    this.bus.publish("fill", fill);
  }
}
