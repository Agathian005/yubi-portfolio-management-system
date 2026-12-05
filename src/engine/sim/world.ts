import type { Cents, PriceCents } from "../core/money";
import type { ProfileState } from "../domain/mandate";
import type { Asset, Client, Mandate, MarketDay } from "../domain/types";
import type { Account } from "../ledger/account";
import type { MarketPath } from "../market/generator";
import type { RiskModel } from "../agents/risk";

/**
 * Blackboard shared by all agents. Each field has exactly one writer agent
 * (noted below); all others get read access. Mutations to client money happen
 * only through the Custodian.
 */
export class World {
  day = 0;
  snapshot!: MarketDay; // writer: Simulation.open (from the MarketPath)
  risk: RiskModel | null = null; // writer: RiskAgent
  readonly accounts = new Map<string, Account>(); // writer: Custodian
  readonly mandates = new Map<string, Mandate>(); // writer: SuitabilityAgent
  readonly profiles = new Map<string, ProfileState>(); // writer: ClientServiceAgent
  readonly reserved = new Map<string, Cents>(); // writer: ClientServiceAgent
  readonly clientsById: Map<string, Client>;
  readonly assetIndex: Map<string, number>;

  constructor(
    readonly market: MarketPath,
    readonly assets: readonly Asset[],
    readonly clients: readonly Client[],
  ) {
    this.assetIndex = new Map(assets.map((a, i) => [a.id, i]));
    this.clientsById = new Map(clients.map((c) => [c.id, c]));
  }

  /** The asset with this id, or undefined. */
  asset(id: string): Asset | undefined {
    const i = this.assetIndex.get(id);
    return i === undefined ? undefined : this.assets[i];
  }

  /** Today's close in integer cents. */
  readonly mark = (assetId: string): PriceCents => {
    const i = this.assetIndex.get(assetId);
    if (i === undefined) return 0;
    return this.snapshot.priceCents[i] as PriceCents;
  };

  /** True if the asset cannot trade today. */
  isHalted(assetId: string): boolean {
    const i = this.assetIndex.get(assetId);
    return i === undefined ? false : (this.snapshot.halted[i] ?? false);
  }

  /** Today's average daily volume for the asset, in milli-shares (0 for an unknown id). */
  adv(assetId: string): number {
    const i = this.assetIndex.get(assetId);
    return i === undefined ? 0 : (this.snapshot.advShares[i] ?? 0);
  }

  /** The account's value at today's close, in cents (0 for an unknown client). */
  nav(clientId: string): Cents {
    const acct = this.accounts.get(clientId);
    return acct ? acct.nav(this.mark) : 0;
  }
}
