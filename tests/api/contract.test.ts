import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";

// The web image is built from src/contracts and src/web alone, so the contract must not import anything.
test("the API contract is self-contained", () => {
  const source = readFileSync(new URL("../../src/contracts/api.ts", import.meta.url), "utf8");
  expect(source.match(/^\s*(import|export)\b[^;]*\bfrom\s+["']/gm) ?? []).toEqual([]);
});
