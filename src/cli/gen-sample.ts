#!/usr/bin/env bun
/**
 * Regenerates the committed sample evaluation data (data/sample/*.json).
 *   bun run src/cli/gen-sample.ts [--seed 2026] [--clients 50] [--days 504] [--out data/sample]
 * Evaluators can drop their own universe.json / clients.json in a directory with the
 * same schema and run with --data <dir> (or DATA_DIR=<dir>).
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Rng } from "../engine/core/rng";
import { generateClients } from "../engine/domain/clients";
import { generateUniverse } from "../engine/domain/universe";
import { parseSimArgs } from "./args";

const args = parseSimArgs(process.argv.slice(2), {});
const seed = args.seed ?? 2026;
const out = args.out ?? "data/sample";
const root = new Rng(seed);
const universe = generateUniverse(root.fork("universe"), { includeAllOptional: true });
const clients = generateClients(root.fork("clients"), args.clients ?? 50, args.days ?? 504, universe.assets);
mkdirSync(out, { recursive: true });
writeFileSync(join(out, "universe.json"), `${JSON.stringify(universe, null, 2)}\n`);
writeFileSync(join(out, "clients.json"), `${JSON.stringify(clients, null, 2)}\n`);
console.log(`wrote ${universe.assets.length} assets and ${clients.length} clients to ${out} (seed ${seed})`);
