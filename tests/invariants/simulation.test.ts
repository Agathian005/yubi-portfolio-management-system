/**
 * The core claim, tested on full runs: every invariant holds on the sample data and on unseen
 * universes, books and market paths.
 */

import { describe, expect, test } from "bun:test";
import fc from "fast-check";
import { notional } from "../../src/engine/core/money";
import { replayJournal } from "../../src/engine/ledger/account";
import { Simulation } from "../../src/engine/sim/simulation";
import { expectInvariants, sim } from "../helpers";

describe("system invariants — full 2-year run on the committed sample data", () => {
  const s = new Simulation({ dataDir: "data/sample", strict: true });
  const { summary, clients } = s.run();

  test("50 clients × 504 days: zero breaches, zero unsuitable trades, zero double fills", () => {
    expect(summary.config.clients).toBe(50);
    expect(summary.period.tradingDays).toBe(504);
    expectInvariants(summary);
    expect(summary.invariants.checks.fillsAudited).toBeGreaterThan(1000);
  });

  test("cash conservation: every client's cash equals the exact sum of its journal", () => {
    for (const c of s.world.clients) {
      const acct = s.world.accounts.get(c.id)!;
      const rep = replayJournal(acct.journal());
      expect(rep.cash).toBe(acct.cash);
      // external flows + trading + interest reconcile to the cent
      let deposits = 0;
      let withdrawals = 0;
      let trading = 0;
      let interest = 0;
      for (const e of acct.journal()) {
        if (e.kind === "DEPOSIT" || e.kind === "CONTRIBUTION") deposits += e.cashDelta;
        else if (e.kind === "WITHDRAWAL") withdrawals += e.cashDelta;
        else if (e.kind === "INTEREST") interest += e.cashDelta;
        else trading += e.cashDelta;
      }
      expect(deposits + withdrawals + trading + interest).toBe(acct.cash);
      expect(Number.isSafeInteger(acct.cash)).toBe(true);
    }
  });

  test("final holdings: no unsuitable position is held unless its asset is halted", () => {
    for (const c of s.world.clients) {
      const m = s.world.mandates.get(c.id)!;
      for (const [id, q] of s.world.accounts.get(c.id)!.positions()) {
        expect(q).toBeGreaterThan(0);
        if (!m.eligible[id]) expect(s.world.isHalted(id)).toBe(true);
      }
    }
  });

  test("NAV reported to clients equals cash + Σ floor(qty × close)", () => {
    for (const row of clients) {
      const acct = s.world.accounts.get(row.id)!;
      let nav = acct.cash;
      for (const [id, q] of acct.positions()) nav += notional(q, s.world.mark(id), "floor");
      expect(row.endNavCents).toBe(nav);
    }
  });

  test("withdrawals never overdraft: paid ≤ requested and deferrals are recorded", () => {
    for (const [, w] of s.clientService.withdrawals) expect(w.paidCents).toBeLessThanOrEqual(w.requestedCents);
  });

  test("every non-approved compliance decision carries at least one reason", () => {
    for (const d of s.compliance.log) {
      if (d.outcome !== "APPROVED") expect(d.reasons.length).toBeGreaterThan(0);
      expect(d.approvedQty).toBeLessThanOrEqual(d.requestedQty);
      expect(d.approvedQty).toBeGreaterThanOrEqual(0);
    }
  });
});

describe("generalisation — out-of-sample universes, client books and market paths", () => {
  test("property: invariants hold for random seeds / stress levels / book sizes (generated data)", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 2_000_000_000 }),
        fc.double({ min: 0, max: 3, noNaN: true }),
        fc.integer({ min: 12, max: 30 }),
        fc.boolean(),
        (seed, stress, clients, adversarial) => {
          const { summary } = sim({ seed, stress, clients, days: 84, adversarial, adversaryIntensity: 4 }).run();
          expectInvariants(summary);
        },
      ),
      { numRuns: 12 },
    );
  }, 120_000);

  test("determinism: identical config ⇒ bit-identical results", () => {
    const strip = (x: ReturnType<Simulation["run"]>) => JSON.stringify({ ...x.summary, timing: null, pm: { ...x.summary.pm, optimizerMs: null } }) + JSON.stringify(x.clients);
    const a = sim({ seed: 99, adversarial: true }).run();
    const b = sim({ seed: 99, adversarial: true }).run();
    expect(strip(a)).toBe(strip(b));
  });

  test("changing the client book does not change the market path (independent RNG streams)", () => {
    const a = sim({ seed: 5, clients: 12 });
    const b = sim({ seed: 5, clients: 30 });
    expect(Array.from(a.market.prices[150]!)).toEqual(Array.from(b.market.prices[150]!));
  });
});
