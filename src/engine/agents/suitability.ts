import type { Bus } from "../core/bus";
import { buildMandate, minCashBpsFor } from "../domain/mandate";
import type { Client, Mandate } from "../domain/types";
import type { World } from "../sim/world";
import type { ClientServiceAgent } from "./client-service";

const LIQUIDITY_HORIZON_DAYS = 63;
/** A cash-floor move smaller than this does not justify a new mandate version. */
const MATERIAL_CASH_FLOOR_BPS = 50;

/**
 * Suitability / IPS desk: turns a client's current profile into a Mandate
 * (eligible products, concentration and group limits, cash floor, vol ceiling).
 * Mandates are versioned; a new version is issued only when something material
 * changes, and every version change forces a portfolio review.
 */
export class SuitabilityAgent {
  readonly history: Array<{ clientId: string; day: number; version: number; reason: string }> = [];
  private readonly deRiskedAt = new Map<string, boolean>();

  constructor(
    private readonly world: World,
    private readonly bus: Bus,
    private readonly clientService: ClientServiceAgent,
  ) {}

  /**
   * The mandate in force for this client today. Rebuilt only when the profile, the de-risk flag or the cash
   * floor has materially changed; otherwise the current one is kept.
   */
  ensure(client: Client, day: number, opts: { profileChanged: boolean; deRisk: boolean }): Mandate {
    const prev = this.world.mandates.get(client.id);
    const nav = Math.max(1, this.world.nav(client.id));
    const liquidityNeed = Math.min(1, this.clientService.upcomingWithdrawals(client, day, LIQUIDITY_HORIZON_DAYS) / nav);
    // Nothing a mandate depends on has moved: keep the one in force without rebuilding it.
    const unchanged =
      prev !== undefined &&
      !opts.profileChanged &&
      this.deRiskedAt.get(client.id) === opts.deRisk &&
      Math.abs(prev.minCashBps - minCashBpsFor(liquidityNeed)) < MATERIAL_CASH_FLOOR_BPS;
    if (unchanged) return prev;

    const profile = this.world.profiles.get(client.id)!;
    const next = buildMandate(profile, this.world.assets, { day, version: (prev?.version ?? 0) + 1, liquidityNeed, deRisk: opts.deRisk });
    const reason = prev ? material(prev, next) : "initial IPS";
    if (!reason) return prev!;
    this.deRiskedAt.set(client.id, opts.deRisk);
    this.world.mandates.set(client.id, next);
    this.history.push({ clientId: client.id, day, version: next.version, reason });
    if (prev) this.bus.publish("client.event", { clientId: client.id, day, kind: "MANDATE_REVISED", detail: `v${next.version}: ${reason}` });
    return next;
  }
}

function material(a: Mandate, b: Mandate): string | null {
  if (a.riskScore !== b.riskScore) return `risk score ${a.riskScore}→${b.riskScore}`;
  if (a.buyFrozen !== b.buyFrozen) return b.buyFrozen ? "buys frozen (KYC)" : "buys unfrozen (KYC renewed)";
  for (const id of Object.keys(b.eligible)) {
    if (a.eligible[id] !== b.eligible[id]) return `${id} ${b.eligible[id] ? "now eligible" : `ineligible: ${b.ineligibleReason[id]}`}`;
  }
  if (Math.abs(a.volCap - b.volCap) > 1e-9) return `vol cap ${(a.volCap * 100).toFixed(1)}%→${(b.volCap * 100).toFixed(1)}%`;
  for (const g of Object.keys(b.groupBands) as Array<keyof Mandate["groupBands"]>) {
    if (a.groupBands[g].maxBps !== b.groupBands[g].maxBps) return `${g} cap ${a.groupBands[g].maxBps}→${b.groupBands[g].maxBps}bps`;
  }
  if (Math.abs(a.minCashBps - b.minCashBps) >= MATERIAL_CASH_FLOOR_BPS) return `cash floor ${a.minCashBps}→${b.minCashBps}bps`;
  return null;
}
