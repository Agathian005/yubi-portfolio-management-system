/**
 * Client books: generating a realistic one from archetypes (retirees, accumulators, whales, edge
 * cases) and validating one loaded from JSON.
 */

import { dollarsToCents } from "../core/money";
import type { Rng } from "../core/rng";
import type { AccountType, Asset, CashFlow, Client, LifeEvent } from "./types";
import { ValidationError } from "./universe";

interface Archetype {
  key: string;
  weight: number;
  age: [number, number];
  risk: [number, number];
  horizon: [number, number];
  capital: [number, number]; // dollars, log-uniform
  account: AccountType[];
  sophisticatedP: number;
  drawdown: [number, number];
  flows: "accumulate" | "decumulate" | "endowment" | "none";
  /** Chance the client retires during the run and lowers their risk score by one. */
  retireP?: number;
}

const ARCHETYPES: Archetype[] = [
  { key: "Accumulator", weight: 0.25, age: [24, 40], risk: [3, 5], horizon: [15, 35], capital: [5e3, 4e5], account: ["RETIREMENT", "TAXABLE"], sophisticatedP: 0.25, drawdown: [0.2, 0.4], flows: "accumulate" },
  { key: "Mid-career", weight: 0.2, age: [40, 55], risk: [2, 4], horizon: [8, 20], capital: [1e5, 2e6], account: ["TAXABLE", "RETIREMENT"], sophisticatedP: 0.3, drawdown: [0.15, 0.3], flows: "accumulate" },
  { key: "Pre-retiree", weight: 0.15, age: [55, 64], risk: [2, 3], horizon: [4, 10], capital: [3e5, 3e6], account: ["RETIREMENT", "TAXABLE"], sophisticatedP: 0.2, drawdown: [0.1, 0.2], flows: "none", retireP: 0.6 },
  { key: "Retiree", weight: 0.2, age: [65, 88], risk: [1, 2], horizon: [2, 12], capital: [2e5, 5e6], account: ["RETIREMENT", "TAXABLE"], sophisticatedP: 0.1, drawdown: [0.06, 0.15], flows: "decumulate" },
  { key: "Trust", weight: 0.1, age: [30, 90], risk: [2, 4], horizon: [20, 50], capital: [2e6, 2e7], account: ["TRUST"], sophisticatedP: 0.8, drawdown: [0.15, 0.25], flows: "endowment" },
  { key: "HNW Aggressive", weight: 0.1, age: [30, 60], risk: [4, 5], horizon: [10, 25], capital: [1e6, 3e7], account: ["TAXABLE", "TRUST"], sophisticatedP: 0.9, drawdown: [0.25, 0.45], flows: "none" },
];

function logUniform(rng: Rng, lo: number, hi: number): number {
  return Math.exp(rng.uniform(Math.log(lo), Math.log(hi)));
}

function pickArchetype(rng: Rng): Archetype {
  const u = rng.next();
  let acc = 0;
  for (const a of ARCHETYPES) {
    acc += a.weight;
    if (u < acc) return a;
  }
  return ARCHETYPES[ARCHETYPES.length - 1] as Archetype;
}

function scheduleFlows(rng: Rng, a: Archetype, capitalCents: number, days: number): CashFlow[] {
  const flows: CashFlow[] = [];
  const offset = rng.int(1, 20);
  if (a.flows === "accumulate") {
    const monthly = Math.max(10_000, Math.round(capitalCents * rng.uniform(0.005, 0.02)));
    for (let d = offset; d < days; d += 21) flows.push({ day: d, amountCents: monthly, kind: "CONTRIBUTION" });
  } else if (a.flows === "decumulate") {
    const monthly = Math.round((capitalCents * rng.uniform(0.03, 0.06)) / 12);
    for (let d = offset; d < days; d += 21) flows.push({ day: d, amountCents: monthly, kind: "WITHDRAWAL" });
  } else if (a.flows === "endowment") {
    const quarterly = Math.round((capitalCents * rng.uniform(0.03, 0.05)) / 4);
    for (let d = offset; d < days; d += 63) flows.push({ day: d, amountCents: quarterly, kind: "WITHDRAWAL" });
  }
  return flows;
}

/**
 * Generates a heterogeneous client book. Beyond the archetype mix, a set of
 * operationally hostile situations is guaranteed to appear at least once in any
 * book of >= 12 clients (assigned to rng-chosen clients, at rng-chosen days):
 * tiny account, whale account, everything-excluded account, forced divestment,
 * KYC lapse, risk downgrade, emergency withdrawal, horizon collapse.
 */
export function generateClients(rng: Rng, count: number, days: number, assets: readonly Asset[]): Client[] {
  const clients: Client[] = [];
  for (let i = 0; i < count; i++) {
    const a = pickArchetype(rng);
    const capital = dollarsToCents(Math.round(logUniform(rng, a.capital[0], a.capital[1])));
    const c: Client = {
      id: `C${String(i + 1).padStart(3, "0")}`,
      label: `${a.key} ${String(i + 1).padStart(3, "0")}`,
      age: rng.int(a.age[0], a.age[1]),
      accountType: rng.pick(a.account),
      riskScore: rng.int(a.risk[0], a.risk[1]),
      horizonYears: rng.int(a.horizon[0], a.horizon[1]),
      sophisticated: rng.bool(a.sophisticatedP),
      initialCashCents: capital,
      drawdownTolerance: Math.round(rng.uniform(a.drawdown[0], a.drawdown[1]) * 100) / 100,
      exclusions: { tags: [], assetIds: [] },
      cashflows: scheduleFlows(rng, a, capital, days),
      events: [],
    };
    if (rng.bool(0.15)) c.exclusions.tags.push("fossil");
    if (rng.bool(0.1)) c.exclusions.tags.push("crypto");
    if (a.retireP && rng.bool(a.retireP)) {
      c.events.push({ day: rng.int(Math.floor(days * 0.3), Math.floor(days * 0.8)), type: "RISK_CHANGE", riskScore: Math.max(1, c.riskScore - 1), reason: "Retirement" });
    }
    if (rng.bool(0.08)) {
      const d = rng.int(10, Math.max(11, days - 60));
      c.events.push({ day: d, type: "KYC_EXPIRED" }, { day: d + rng.int(5, 40), type: "KYC_RENEWED" });
    }
    clients.push(c);
  }

  if (count >= 12) injectEdgeCases(rng.fork("edge-cases"), clients, days, assets);
  for (const c of clients) {
    c.events.sort((x, y) => x.day - y.day);
    c.cashflows.sort((x, y) => x.day - y.day);
  }
  return clients;
}

function injectEdgeCases(rng: Rng, clients: Client[], days: number, assets: readonly Asset[]): void {
  const idx = rng.shuffle(clients.map((_, i) => i));
  const take = () => clients[idx.shift()!]!;
  const mid = () => rng.int(Math.floor(days * 0.2), Math.floor(days * 0.8));

  const tiny = take();
  tiny.initialCashCents = dollarsToCents(rng.int(1_000, 3_000));
  tiny.label = `Micro account ${tiny.id.slice(1)}`;
  tiny.cashflows = tiny.cashflows.filter((f) => f.kind === "CONTRIBUTION");

  const whale = take();
  whale.initialCashCents = dollarsToCents(rng.int(60, 120) * 1_000_000);
  whale.riskScore = Math.max(whale.riskScore, 3);
  whale.horizonYears = Math.max(whale.horizonYears, 8);
  whale.label = `Whale ${whale.id.slice(1)}`;

  // Excludes every product but the safest one: every tag the shelf uses, then each untagged product by id.
  const locked = take();
  const safest = assets.reduce((best, x) => (x.riskRating < best.riskRating ? x : best));
  locked.exclusions.tags.push(...new Set(assets.flatMap((x) => x.tags).filter((t) => !safest.tags.includes(t))));
  locked.exclusions.assetIds.push(...assets.filter((x) => x !== safest && x.tags.length === 0).map((x) => x.id));
  locked.label = `Heavily-restricted ${locked.id.slice(1)}`;

  const divest = take();
  divest.events.push({ day: mid(), type: "ADD_EXCLUSION", tag: "sector" }, { day: mid(), type: "ADD_EXCLUSION", tag: "fossil" });

  const kyc = take();
  const kd = mid();
  kyc.events.push({ day: kd, type: "KYC_EXPIRED" }, { day: Math.min(days - 1, kd + rng.int(10, 60)), type: "KYC_RENEWED" });

  const downgrade = take();
  downgrade.riskScore = 5;
  downgrade.sophisticated = true;
  downgrade.accountType = "TAXABLE";
  downgrade.events.push({ day: mid(), type: "RISK_CHANGE", riskScore: 1, reason: "Health event: capital preservation" });

  const emergency = take();
  emergency.cashflows.push({ day: mid(), amountCents: Math.round(emergency.initialCashCents * rng.uniform(0.3, 0.6)), kind: "WITHDRAWAL" });

  const horizon = take();
  horizon.events.push({ day: mid(), type: "HORIZON_CHANGE", horizonYears: 1 });

  const upgrade = take();
  upgrade.riskScore = 2;
  upgrade.events.push({ day: mid(), type: "RISK_CHANGE", riskScore: 4, reason: "Inheritance, longer horizon" });

  const drainer = take();
  drainer.cashflows = [];
  for (let d = rng.int(1, 10); d < days; d += 21) {
    drainer.cashflows.push({ day: d, amountCents: Math.round(drainer.initialCashCents * 0.05), kind: "WITHDRAWAL" });
  }
  drainer.label = `Depleting ${drainer.id.slice(1)}`;
}

const EVENT_TYPES = new Set<LifeEvent["type"]>(["RISK_CHANGE", "KYC_EXPIRED", "KYC_RENEWED", "ADD_EXCLUSION", "HORIZON_CHANGE"]);

/**
 * Check client records loaded from JSON and return them typed. Throws ValidationError naming the first bad
 * field, so bad input fails at load time rather than mid-run.
 */
export function validateClients(raw: unknown): Client[] {
  if (!Array.isArray(raw) || raw.length === 0) throw new ValidationError("clients must be a non-empty array");
  const ids = new Set<string>();
  return raw.map((c: Client, i: number) => {
    const where = `clients[${i}]`;
    if (typeof c?.id !== "string" || c.id.length === 0 || c.id.length > 32) throw new ValidationError(`${where}.id invalid`);
    if (ids.has(c.id)) throw new ValidationError(`${where}: duplicate id ${c.id}`);
    ids.add(c.id);
    if (!Number.isInteger(c.riskScore) || c.riskScore < 1 || c.riskScore > 5) throw new ValidationError(`${c.id}: riskScore must be integer 1..5`);
    if (!Number.isInteger(c.age) || c.age < 18 || c.age > 120) throw new ValidationError(`${c.id}: age must be 18..120`);
    if (!(c.horizonYears > 0)) throw new ValidationError(`${c.id}: horizonYears must be > 0`);
    if (!["TAXABLE", "RETIREMENT", "TRUST"].includes(c.accountType)) throw new ValidationError(`${c.id}: bad accountType`);
    if (!Number.isSafeInteger(c.initialCashCents) || c.initialCashCents <= 0) throw new ValidationError(`${c.id}: initialCashCents must be a positive integer`);
    if (c.initialCashCents > 1e13) throw new ValidationError(`${c.id}: initialCashCents exceeds $100bn sanity bound`);
    if (!(c.drawdownTolerance > 0 && c.drawdownTolerance < 1)) throw new ValidationError(`${c.id}: drawdownTolerance must be in (0,1)`);
    if (typeof c.sophisticated !== "boolean") throw new ValidationError(`${c.id}: sophisticated must be boolean`);
    const ex = c.exclusions ?? { tags: [], assetIds: [] };
    if (!Array.isArray(ex.tags) || !Array.isArray(ex.assetIds)) throw new ValidationError(`${c.id}: exclusions malformed`);
    for (const f of c.cashflows ?? []) {
      if (!Number.isInteger(f.day) || f.day < 0) throw new ValidationError(`${c.id}: cashflow day invalid`);
      if (!Number.isSafeInteger(f.amountCents) || f.amountCents <= 0) throw new ValidationError(`${c.id}: cashflow amount must be a positive integer`);
      if (f.kind !== "CONTRIBUTION" && f.kind !== "WITHDRAWAL") throw new ValidationError(`${c.id}: cashflow kind invalid`);
    }
    for (const e of c.events ?? []) {
      if (!EVENT_TYPES.has(e.type) || !Number.isInteger(e.day) || e.day < 0) throw new ValidationError(`${c.id}: event invalid`);
      if (e.type === "RISK_CHANGE" && (!Number.isInteger(e.riskScore) || e.riskScore < 1 || e.riskScore > 5)) throw new ValidationError(`${c.id}: RISK_CHANGE riskScore invalid`);
      if (e.type === "HORIZON_CHANGE" && !(e.horizonYears > 0)) throw new ValidationError(`${c.id}: HORIZON_CHANGE invalid`);
    }
    return {
      ...c,
      label: typeof c.label === "string" ? c.label : c.id,
      exclusions: { tags: [...ex.tags], assetIds: [...ex.assetIds] },
      cashflows: [...(c.cashflows ?? [])].sort((x, y) => x.day - y.day),
      events: [...(c.events ?? [])].sort((x, y) => x.day - y.day),
    };
  });
}
