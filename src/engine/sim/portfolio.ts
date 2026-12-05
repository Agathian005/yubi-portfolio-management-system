import { notional, type Cents } from "../core/money";
import type { World } from "./world";

/** An account's value, cash and weights at today's prices. */
export interface PortfolioView {
  nav: Cents;
  cash: Cents;
  reserved: Cents;
  /** NAV after pending withdrawals are paid. */
  investable: Cents;
  values: Cents[];
  /** Weights over assets + cash relative to investable NAV (cash net of reserved). */
  weights: Float64Array;
}

/** The current PortfolioView of one client's account. */
export function viewOf(world: World, clientId: string): PortfolioView {
  const acct = world.accounts.get(clientId)!;
  return weightsOf(world, acct.cash, (id) => acct.qty(id), world.reserved.get(clientId) ?? 0);
}

/**
 * Values and weights for any holdings, real or hypothetical (compliance's
 * shadow ledger uses this too, so both measure volatility the same way).
 */
export function weightsOf(world: World, cash: Cents, qtyOf: (assetId: string) => number, reserved: Cents): PortfolioView {
  const n = world.assets.length;
  const values: Cents[] = new Array(n);
  let invested = 0;
  for (let i = 0; i < n; i++) {
    const id = world.assets[i]!.id;
    values[i] = notional(qtyOf(id), world.mark(id), "floor");
    invested += values[i]!;
  }
  const nav = cash + invested;
  const investable = nav - reserved;
  const weights = new Float64Array(n + 1);
  if (investable > 0) {
    for (let i = 0; i < n; i++) weights[i] = values[i]! / investable;
    weights[n] = (cash - reserved) / investable;
  } else {
    weights[n] = 1;
  }
  return { nav, cash, reserved, investable, values, weights };
}
