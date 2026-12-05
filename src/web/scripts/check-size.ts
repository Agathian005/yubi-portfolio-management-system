#!/usr/bin/env bun
/**
 * First-view size budget, run after `next build`.
 *
 * Every route here is prerendered, so its HTML lists exactly what a cold visit
 * downloads before the page can start: <script src>, preloaded scripts and
 * stylesheets. Each asset is Brotli-compressed and counted once per route.
 * "Shared" assets are those every route loads; the rest are route-specific.
 *
 * Fails (exit 1) above: 150 kB cold-entry JS, 50 kB route-specific JS,
 * 20 kB first-view CSS. Lazily imported chunks (the charts) are not in the
 * first view and are listed separately.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { brotliCompressSync, constants } from "node:zlib";

const BUDGET = { entryJs: 150_000, routeJs: 50_000, css: 20_000 };
const NEXT = fileURLToPath(new URL("../.next/", import.meta.url));
const ROUTES: Record<string, string> = { "/": "index", "/clients": "clients", "/compliance": "compliance", "/market": "market" };

const brotliCache = new Map<string, number>();
function brotliBytes(asset: string): number {
  let size = brotliCache.get(asset);
  if (size === undefined) {
    const file = readFileSync(join(NEXT, asset.replace(/^\/_next\//, "")));
    size = brotliCompressSync(file, { params: { [constants.BROTLI_PARAM_QUALITY]: 11 } }).length;
    brotliCache.set(asset, size);
  }
  return size;
}

function assetsOf(html: string): { js: Set<string>; css: Set<string> } {
  const js = new Set<string>();
  const css = new Set<string>();
  for (const [tag] of html.matchAll(/<(?:script|link)\b[^>]*>/g)) {
    if (/\bnomodule\b/i.test(tag)) continue; // legacy polyfills: modern browsers never fetch them
    const url = tag.match(/(?:src|href)="(\/_next\/static\/[^"?]+)/)?.[1];
    if (!url) continue;
    if (url.endsWith(".js")) js.add(url);
    else if (url.endsWith(".css")) css.add(url);
  }
  return { js, css };
}

const routes = Object.entries(ROUTES).map(([route, file]) => ({ route, ...assetsOf(readFileSync(join(NEXT, "server/app", `${file}.html`), "utf8")) }));
const shared = new Set([...routes[0]!.js].filter((a) => routes.every((r) => r.js.has(a))));
const sum = (assets: Iterable<string>) => [...assets].reduce((total, a) => total + brotliBytes(a), 0);
const kb = (bytes: number) => `${(bytes / 1000).toFixed(1)} kB`;

let failed = false;
console.log(`First-view budget (Brotli): entry JS ≤ ${kb(BUDGET.entryJs)}, route JS ≤ ${kb(BUDGET.routeJs)}, CSS ≤ ${kb(BUDGET.css)}\n`);
console.log(`shared JS (every route): ${kb(sum(shared))}`);
for (const r of routes) {
  const entryJs = sum(r.js);
  const routeJs = sum([...r.js].filter((a) => !shared.has(a)));
  const css = sum(r.css);
  const over = entryJs > BUDGET.entryJs || routeJs > BUDGET.routeJs || css > BUDGET.css;
  failed ||= over;
  console.log(`${over ? "FAIL" : "ok  "} ${r.route.padEnd(12)} entry JS ${kb(entryJs).padStart(9)} | route JS ${kb(routeJs).padStart(8)} | CSS ${kb(css).padStart(8)}`);
}

const firstView = new Set(routes.flatMap((r) => [...r.js]));
const lazy = readdirSync(join(NEXT, "static/chunks"))
  .filter((f) => f.endsWith(".js"))
  .map((f) => `/_next/static/chunks/${f}`)
  .filter((a) => !firstView.has(a));
console.log(`\nloaded on demand (not in any first view): ${lazy.length} chunks, ${kb(sum(lazy))}`);
process.exit(failed ? 1 : 0);
