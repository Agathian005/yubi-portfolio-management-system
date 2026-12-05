import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Rng } from "../core/rng";
import { TRADING_DAYS_PER_YEAR } from "../core/stats";
import { generateClients, validateClients } from "../domain/clients";
import type { Client, Universe } from "../domain/types";
import type { ShockEvent } from "../market/generator";
import { generateUniverse, validateUniverse, ValidationError } from "../domain/universe";

/** Settings for one simulation run. */
export interface SimConfig {
  /** Seed for the market path (and for generated universe/clients when no data dir). */
  seed: number;
  /** Number of clients to generate (ignored when clients are loaded from disk). */
  clients: number;
  /** Trading days to simulate (2 years = 504). */
  days: number;
  warmupDays: number;
  stress: number;
  adversarial: boolean;
  adversaryIntensity: number;
  startDate: string;
  /** Throw on the first audit violation instead of recording it. */
  strict: boolean;
  /** Directory with universe.json and/or clients.json (sample or out-of-sample evaluation data). */
  dataDir?: string;
  /** Programmatic overrides (tests / scenario injection). */
  universe?: Universe;
  shocks?: ShockEvent[];
  clientBook?: Client[];
}

/** The take-home scenario: 50 clients, two years, normal stress, seed 42. */
export const DEFAULT_CONFIG: SimConfig = {
  seed: 42,
  clients: 50,
  days: 504,
  warmupDays: TRADING_DAYS_PER_YEAR,
  stress: 1,
  adversarial: false,
  adversaryIntensity: 3,
  startDate: "2025-01-02",
  strict: false,
};

/** DEFAULT_CONFIG with `overrides` applied, validated. Throws ValidationError for an out-of-range setting. */
export function makeConfig(overrides: Partial<SimConfig> = {}): SimConfig {
  const cfg = { ...DEFAULT_CONFIG, ...overrides };
  if (!Number.isInteger(cfg.seed) || cfg.seed < 0) throw new ValidationError("seed must be a non-negative integer");
  if (!Number.isInteger(cfg.days) || cfg.days < 1 || cfg.days > 5040) throw new ValidationError("days must be 1..5040");
  if (!Number.isInteger(cfg.clients) || cfg.clients < 1 || cfg.clients > 20_000) throw new ValidationError("clients must be 1..20000");
  if (!(cfg.stress >= 0 && cfg.stress <= 5)) throw new ValidationError("stress must be 0..5");
  if (!Number.isInteger(cfg.warmupDays) || cfg.warmupDays < 20) throw new ValidationError("warmupDays must be >= 20");
  return cfg;
}

/** The universe and client book a run starts from, and where they came from (file paths, or `generated(seed=…)`). */
export interface Inputs {
  universe: Universe;
  clients: Client[];
  source: string;
}

function readJson(path: string): unknown {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch (e) {
    throw new ValidationError(`cannot parse ${path}: ${(e as Error).message}`);
  }
}

/**
 * Load the universe and clients from `cfg.dataDir` when given, else use the ones passed in the config, else
 * generate them from the seed.
 */
export function resolveInputs(cfg: SimConfig): Inputs {
  const root = new Rng(cfg.seed);
  let universe = cfg.universe;
  let clients = cfg.clientBook;
  const sources: string[] = [];
  if (cfg.dataDir) {
    const u = join(cfg.dataDir, "universe.json");
    const c = join(cfg.dataDir, "clients.json");
    if (!universe && existsSync(u)) {
      universe = readJson(u) as Universe;
      sources.push(u);
    }
    if (!clients && existsSync(c)) {
      clients = readJson(c) as Client[];
      sources.push(c);
    }
  }
  universe = validateUniverse(structuredClone(universe ?? generateUniverse(root.fork("universe"))));
  clients = validateClients(structuredClone(clients ?? generateClients(root.fork("clients"), cfg.clients, cfg.days, universe.assets)));
  return { universe, clients, source: sources.length ? sources.join(", ") : `generated(seed=${cfg.seed})` };
}
