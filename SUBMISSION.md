# SUBMISSION

- **Problem:** 5 — Autonomous Portfolio Management System
- **Candidate Name:** Agathian
- **Institution & Roll Identifier:** 23BKT0137
- **GitHub Repo:** https://github.com/Agathian005/yubi-portfolio-management-system
- **Target Commit Hash:** 4a20b8751f9395f9a768f871ddda345a9a10c4b0

## 1. Problem Definition
Manage 50 heterogeneous accounts autonomously for 504 trading days through regime shifts, crashes, halts, withdrawals and profile changes, with **zero compliance breaches and zero unsuitable trades**. The system must generalize to unseen books, markets and hostile agents.

## 2. Solution Approach
Eleven deterministic agents share a synchronous typed bus; there is no LLM in the trade path.

For the user:
- `docker run --rm autopilot-api:local bun run src/cli/run.ts --seed 42 --stress 1` runs the sample simulation and prints the invariant report.
- The dashboard shows AUM, per-client mandates, holdings vs. limits, trades and every stopped order with its reason.
- *Run a scenario* re-runs everything with any seed, stress level, generated book or adversary.

Trade-offs: determinism over parallelism (bit-for-bit replay), and hard limits over alpha.

## 3. UI Design
- **Stack:** Next.js 16, shadcn/ui and Recharts behind a route-handler proxy to Elysia.
- **Pages:** Overview (KPIs, regime-shaded AUM, invariants, rejection reasons, run controls), Clients (TWR vs. policy, drawdown vs. tolerance, allocation, mandate history), Compliance (filterable decision log), Market.
- **Accessibility:** colour-vision-validated palette; status always shown as icon + label.

## 4. System Architecture & Technical Approach
**Pipeline:** MarketData → Risk → per client (rotating priority): ClientService → Suitability → PortfolioManager → Trader → **Compliance** → Execution → Custodian. An independent **Auditor** watches; an Adversary attacks.

**Market.** Six-factor model with Student-t(5) shocks under a 3-state Markov regime, plus crashes and halts.

**Optimizer.**
- Objective: max μᵀw − (λ/2)wᵀΣw − (γ/2)‖w−w₀‖². Σ is Ledoit-Wolf shrunk; μ is equilibrium plus a momentum tilt.
- Constraints: ℓ ≤ w ≤ u, group bands, 1ᵀw = 1, halted assets frozen.
- Solver: FISTA with **exact polytope projection** (nested KKT bisection). The vol cap is enforced by doubling λ.

**Compliance.**
- A shadow ledger processes sells first; each buy is resized to its largest compliant quantity by binary search (every rule is monotone in quantity).
- Integer cents × milli-shares with cross-multiplied checks, `v·10⁴ ≤ cap_bps·NAV_floor`, where NAV_floor deducts reserved withdrawals and the daily cost headroom.
- Batch vol fallback: full → sells-only → mandatory-only.

**Approvals.** Unforgeable single-use capabilities (`WeakSet`).

## 5. Invariants, Concurrency & Edge Conditions
**Invariants** (verified by an Auditor that shares no code with Compliance; strict mode throws):
- no unsuitable, excluded or KYC-lapsed buys;
- no trade creates or worsens an asset, group, cash-floor or vol breach;
- no negative cash, shorts, double or unapproved fills;
- ledger equals journal replay;
- ADV ≤ 5% per order and ≤ 10% firm-wide.

Market drift counts as a *passive episode* (median cure 1 day), not a breach.

**Concurrency.** Single-threaded, depth-guarded bus; per-agent forked RNG streams.

**Edge cases** (78 tests, fast-check over random books and markets): risk downgrade 5→1, new exclusion, emergency withdrawal, whale and tiny accounts, multi-day halts, injected crashes, forged/replayed/mutated approvals.

## 6. Empirical Benchmarks
**Environment:** Apple M1 Pro, 16 GB, Bun 1.3.14.

**Sample book:**
- 1.12 s for 50 × 504; day p50 / p95 / p99 = 2.1 / 2.8 / 4.0 ms; optimizer p50 / p99 = 0.14 / 0.95 ms.
- 0 breaches over 5,935 fills and 25,200 client-days.

**Out-of-sample sweep:** 20 fresh universes, books and markets, stress 0.5–3, half adversarial.
- **100% pass, 0 violations** across 168,102 fills and 15,121 hostile orders.
- Median Sharpe −0.14 (p10 −0.91, p90 0.73); vol 4.6%; maxDD p50 4.4% / p90 8.3%.
- At least 96% of clients within drawdown tolerance; +0.47% vs. policy.

**Cold `make run`:** 102 s to a healthy dashboard.

## 7. Trade-Off Analysis & Scalability Limits
Throughput is 25k client-days/s at 50 clients and 36k at 500 to 2,000. At 2,000 clients, day p99 reaches 278 ms and process memory 837 MB.

**10× bottlenecks → remediation:**
- in-memory per-client series → stream to columnar storage;
- full auditor sweep → incremental audit;
- serialized client loop → shard workers plus a central ADV-reservation service (the only cross-client coupling).

Returns are modest by design.

## 8. AI Assistance Audit Log
**Tool:** Claude (Claude Code) for scaffolding, the optimizer, agents, tests and the UI. All of it was reviewed and test-verified.

**Flaw 1 — orderId-keyed verdicts.**
- *Flaw:* generated Compliance stored verdicts in `Map<orderId, …>`, so a duplicated ID inherited another order's approval.
- *Diagnosis:* adversarial duplicate-ID test.
- *Fix:* identity-keyed verdicts; duplicate IDs rejected.

**Flaw 2 — unbounded Cholesky jitter.**
- *Flaw:* jitter silently "repaired" indefinite matrices.
- *Diagnosis:* property test.
- *Fix:* capped jitter, so invalid input fails loudly.

**Flaw 3 — cure orders dropped.**
- *Flaw:* split group overages produced sub-minimum cure orders that were discarded; 70 passive episodes.
- *Fix:* group-level cure intents, exempt from the minimum.
