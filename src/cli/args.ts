import type { SimConfig } from "../engine/sim/config";

/** Where the sample universe and client book live, relative to the repository root. */
export const SAMPLE_DATA_DIR = "data/sample";

/** Simulation settings from the command line, plus `out` (output folder) and `seeds` (the bench's sweep size). */
export type CliOptions = Partial<SimConfig> & { out?: string; seeds?: number };

const NUMBERS: Array<[flag: string, env: string, key: "seed" | "clients" | "days" | "stress" | "adversaryIntensity" | "seeds"]> = [
  ["seed", "SEED", "seed"],
  ["clients", "CLIENTS", "clients"],
  ["days", "DAYS", "days"],
  ["stress", "STRESS", "stress"],
  ["intensity", "ADVERSARY_INTENSITY", "adversaryIntensity"],
  ["seeds", "SEEDS", "seeds"],
];

const FLAGS: Array<[flag: string, env: string, key: "adversarial" | "strict"]> = [
  ["adversarial", "ADVERSARIAL", "adversarial"],
  ["strict", "STRICT", "strict"],
];

/**
 * Parses `--key value`, `--key=value` and bare `--flag` arguments, falling back
 * to environment variables. Data defaults to the sample evaluation set unless
 * `--generate` (or DATA_DIR=none) asks for a freshly generated book.
 */
export function parseSimArgs(argv: string[], env: Record<string, string | undefined> = process.env): CliOptions {
  const args = new Map<string, string>();
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (!arg.startsWith("--")) continue;
    const [key, inline] = arg.slice(2).split("=", 2) as [string, string | undefined];
    const next = argv[i + 1];
    if (inline !== undefined) args.set(key, inline);
    else if (next !== undefined && !next.startsWith("--")) args.set(key, argv[++i]!);
    else args.set(key, "true");
  }
  const get = (flag: string, envName: string) => args.get(flag) ?? env[envName];

  const out: CliOptions = {};
  for (const [flag, envName, key] of NUMBERS) {
    const raw = get(flag, envName);
    if (raw === undefined) continue;
    const value = Number(raw);
    if (!Number.isFinite(value)) throw new Error(`--${flag} must be a number, got '${raw}'`);
    out[key] = value;
  }
  for (const [flag, envName, key] of FLAGS) {
    const raw = get(flag, envName);
    if (raw !== undefined) out[key] = raw === "true" || raw === "1";
  }

  const data = get("data", "DATA_DIR");
  const generate = args.get("generate") === "true" || data === "none" || data === "";
  if (!generate) out.dataDir = data ?? SAMPLE_DATA_DIR;

  const outDir = get("out", "OUT_DIR");
  if (outDir !== undefined) out.out = outDir;
  return out;
}
