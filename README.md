# Autopilot — Autonomous Multi-Agent Portfolio Management

**Problem 5: Autonomous Portfolio Management System**

Eleven deterministic agents manage **50 client accounts across a simulated two-year horizon (504 trading days)**. Every order passes a pre-trade compliance gate, and an independent auditor re-checks every fill and every account every day. The system is built so that **zero compliance breaches and zero unsuitable trades** hold by construction. An adversary agent with valid credentials, plus forged and replayed approvals, is used to try to break that.

Runtime: **Bun 1.3.14**. Engine and API: TypeScript + **Elysia**. Dashboard: **Next.js 16**, shadcn/ui and Recharts. Tests: `bun:test` + **fast-check**.

---

## Reviewer Quick Start

The project is fully Dockerized. Reviewers can build, test, and run the autonomous portfolio management system without installing Bun or configuring a local development environment.

### Prerequisites

- Git
- Docker Desktop with Docker Compose

### 1. Clone the repository

```bash
git clone https://github.com/Agathian005/yubi-portfolio-management-system.git
cd yubi-portfolio-management-system
```

### 2. Build and run automated tests

```bash
docker build --target test -t portfolio-test .
```

This builds the test environment and runs TypeScript type checking and the automated test suite inside Docker.

### 3. Build the API image

```bash
docker build --target api -t autopilot-api:local .
```

### 4. Run the complete application

```bash
docker compose up --build
```

This builds and starts the API and dashboard containers.

Open the dashboard:

[**http://localhost:3000**](http://localhost:3000)

The API is available at:

[**http://localhost:3001/api**](http://localhost:3001/api)

To stop the application:

```bash
docker compose down
```

### 5. Run a headless portfolio simulation

To execute the simulation without starting the dashboard:

```bash
docker run --rm autopilot-api:local bun run src/cli/run.ts --seed 42 --stress 1
```

This runs the sample evaluation scenario, prints the portfolio performance and independent auditor reports, and generates a results JSON file inside the container.

### 6. Test different market conditions

The simulation supports configurable random seeds and market stress levels.

```bash
# Baseline scenario
docker run --rm autopilot-api:local bun run src/cli/run.ts --seed 42 --stress 1

# Higher market stress
docker run --rm autopilot-api:local bun run src/cli/run.ts --seed 42 --stress 3

# Maximum market stress
docker run --rm autopilot-api:local bun run src/cli/run.ts --seed 42 --stress 5

# Test a different deterministic scenario
docker run --rm autopilot-api:local bun run src/cli/run.ts --seed 123 --stress 3
```

### 7. What reviewers should verify

The independent auditor checks the system against the following safety and compliance invariants:

| Invariant | Expected result |
|---|---:|
| Active compliance breaches | 0 |
| Unsuitable trades | 0 |
| Double fills | 0 |
| Ledger mismatches | 0 |
| Negative cash balances | 0 |
| Short positions | 0 |
| Unapproved fills | 0 |
| Settlement failures | 0 |

The simulation also reports portfolio performance, drawdowns, trading activity, compliance decisions, transaction costs, and execution statistics.

### Additional Docker commands

| Command | Description |
|---|---|
| `docker build --target test -t portfolio-test .` | Runs automated tests and type checking |
| `docker build --target api -t autopilot-api:local .` | Builds the API image |
| `docker compose up --build` | Starts the API and dashboard |
| `docker compose down` | Stops the application |
| `docker run --rm autopilot-api:local bun run src/cli/run.ts --seed 42 --stress 1` | Runs a headless simulation |

All dependencies are version-pinned, and Docker builds use frozen lockfiles for reproducibility.

### Sample Execution Results

The following results were obtained from a deterministic simulation using 50 client accounts, 504 trading days, 16 assets, and seed 42.

**Baseline scenario (`--stress 1`):**

| Metric | Result |
|---|---:|
| Clients | 50 |
| Trading days | 504 |
| Audited fills | 5,935 |
| Client-days audited | 25,200 |
| Active compliance breaches | 0 |
| Unsuitable trades | 0 |
| Double fills | 0 |
| Ledger mismatches | 0 |
| Negative cash balances | 0 |
| Short positions | 0 |
| Unapproved fills | 0 |
| Settlement failures | 0 |
| Simulation runtime | 2.86 seconds |

**Independent Auditor Verdict: PASS**

The auditor verified all 5,935 fills and completed the daily account checks without detecting any invariant violations.

Results are deterministic for a fixed seed and configuration.

## Architecture

```
                         ┌──────────────── World (blackboard, single writer per field) ───────────────┐
                         │ market snapshot · risk model · mandates · ledgers · reserved cash · ADV use │
                         └────────────────────────────────────────────────────────────────────────────┘
 per trading day:
 ┌────────┐  open   MarketData ──► Risk (Ledoit-Wolf cov, μ, drawdown overlay)
 │  Sim   │──────►
 │ clock  │  trade  for each client (rotated order — fair access to firm-wide liquidity):
 └────────┘           ClientService ─ flows, life events, KYC ─► Suitability ─ versioned Mandate ─►
                      PortfolioManager ─ triggers + constrained MVO ─► Trader ─ intents, sizing ─►
                         │ batch.proposed (typed bus, synchronous, depth-first, deterministic)
                         ▼
                      Compliance ── shadow ledger, exact integer limit checks, binary-search resize
                         │ order.approved  (unforgeable single-use capability)
                         ▼
                      Execution ── verify capability · halt/stale/dup checks · cost model ─► Custodian (ledger)
                         │ fill
                         ▼
                      Auditor ── independent re-check of every buy, every fill, every account (N-version)
                    Adversary ── rogue insider (valid credential) + outsider (forged/replayed approvals)
          close   ClientService pays withdrawals · Auditor end-of-day sweep · recorder
```

| Agent | Responsibility | Writes |
|---|---|---|
| **MarketData** | Seeded regime-switching factor model with Student-t shocks, crashes, rallies and halts | market snapshot |
| **ClientService** | Contributions, withdrawals (reserved cash), interest, life events (risk change, KYC lapse, new exclusion, horizon change) | client profile, reserved |
| **Suitability** | Turns a profile into a versioned **Mandate**: eligible products, per-asset and per-group caps, vol cap, cash floor | mandates |
| **Risk** | Ledoit-Wolf shrunk covariance, equilibrium + momentum μ, per-client drawdown de-risk overlay with hysteresis | risk model |
| **PortfolioManager** | Decides *when* to rebalance (drift, breach, cash need, schedule) and *to what* (constrained mean-variance) | — (proposes) |
| **Trader** | Turns target weights into orders with intents (CURE_BREACH, LIQUIDATE_UNSUITABLE, RAISE_CASH, REBALANCE) and cost-aware sizing | — (proposes) |
| **Compliance** | The only issuer of approvals. Approves, resizes to the largest compliant quantity, or rejects with reasons | approvals |
| **Execution** | Fills only genuine, unconsumed approvals; applies spread, impact and commission | — |
| **Custodian** | Owns the ledgers; atomic, validated fills; rejects overdraft, short and duplicate fills | ledgers |
| **Auditor** | Shares no decision code with Compliance. Re-derives suitability from a separate rules table, replays journals, checks ADV caps | violations |
| **Adversary** | 17 attack vectors through the same bus | — |

### Execution flow of one day

1. **open**
   - The market advances one day.
   - The risk model is refit on a rolling window.
   - Daily participation counters reset.
2. **trade**
   - Clients are processed in an order that rotates each day.
   - For each client: cash flows and events are applied, then the mandate is re-derived (a new version only on a material change).
   - The PM checks its triggers and, if any fires, solves for target weights. The Trader builds a batch, which goes to Compliance.
   - Compliance processes **sells before buys** on a shadow ledger. Each order is resized by binary search to the largest quantity that keeps every rule satisfied; this works because every check is monotone in quantity.
   - The batch must also pass a vol rule: post-trade vol ≤ cap, or no worse than before. If it fails, Compliance falls back through tiers: full batch → sells only → mandatory only.
   - Approved orders go to Execution, then the Custodian, and each fill is published to the Auditor.
   - Finally, the adversary acts.
3. **close**
   - Withdrawals are paid from reserved cash.
   - The Auditor sweeps every account against its mandate.
   - Metrics are recorded.

### Guarantees and where they are enforced

| Invariant | Enforced by | Verified by |
|---|---|---|
| No buy of an ineligible or excluded product, and no buys without valid KYC | Compliance (mandate) | Auditor (independent rules), property tests |
| Trades never create or worsen a per-asset, group, cash-floor or vol breach | Compliance (shadow ledger, exact cross-multiplied integer comparisons) | Auditor daily sweep, fast-check |
| No negative cash, no shorts, no double fills | Custodian (atomic validated apply) | Journal replay |
| Only genuine, single-use approvals can fill | Capability objects in a `WeakSet`; credential `WeakMap` | Adversary tests (forge, replay, mutate, duplicate) |
| Per-order ≤ 5% ADV, firm-wide ≤ 10% ADV | Compliance and Execution | Auditor |

Market drift can push a holding over a limit with no trade involved. That is recorded as a **passive episode** (not a breach) together with its time to cure, and the Trader issues cure-only orders that are exempt from the minimum trade size.

**Money** is integer cents and quantities are milli-shares, with BigInt for products. All rounding goes against the client.

---

## Repository layout

```
src/
  engine/   core/ (money, rng, linalg, stats, bus) · domain/ (types, universe, clients, mandate)
            market/ (generator, costs) · optimizer/ (covariance, projection, mvo)
            ledger/ · agents/ (11 agents) · sim/ (world, config, simulation)
  server/   Elysia API (app.ts routes, store.ts latest run and cached JSON, index.ts boot)
  cli/      run.ts (headless) · bench.ts · gen-sample.ts · report.ts
  contracts/api.ts   shared DTO types (API ⇄ web)
  web/      Next.js dashboard (separate lockfile; standalone output)
tests/
  unit/        money, numerics, optimizer, ledger and mandate
  invariants/  full-sample strict run, fast-check generalization over random seeds and books, determinism
  adversarial/ one test per attack vector
  stress/      injected crashes and halts, KYC lapses, emergency withdrawals, 500-client scale
  api/         HTTP contract
data/sample/   evaluation universe (16 products) and client book (50 clients)
```

**Web performance.**
- Every page's header is prerendered. Its data request is preloaded in the HTML head, so it starts while the JavaScript downloads.
- TanStack Query holds one definition per API resource. Pointing at a nav link or an account row starts loading that page's data and code before the click.
- Charts, the client detail panel, the overview's supporting panels and the run form are lazy-loaded, so none of them is in the first view.
- `src/web/scripts/check-size.ts` fails the build if any route's first view goes over 150 kB of JS or 20 kB of CSS (Brotli). It runs during the Docker web build and automated validation workflow.
- `web-vitals` reports LCP, INP and CLS, with attribution, by route and release to `/api/vitals`. That endpoint logs one JSON line per sample. `NEXT_PUBLIC_VITALS_SAMPLE_RATE` sets the sampling rate, and the build argument `RELEASE` tags each sample.

**Dashboard design.**
- A light "ledger" theme: cool ledger-paper ground, green-black ink, one ledger blue for anything you can act on, and red kept for breaches. Every text and icon colour is measured against its background (see the header of `globals.css`). The chart colours are a palette validated for colour-vision deficiency, and every chart carries a legend or a table.
- One typeface, Archivo, served from a pinned package so builds stay offline. Headings use its wide setting and figures its narrow setting with tabular digits.
- The overview opens on the run's verdict and a strip of every account's worst fall against its client's loss tolerance. This is the one piece of the run a reviewer should take in at a glance.

**Code standards.** Both TypeScript projects compile under `strict`, `noUncheckedIndexedAccess`, `noUnusedLocals` and `noUnusedParameters`. There is no `any` and no suppressed error. Every exported function, type and class has a doc comment saying what it does and, where it matters, why.

**Pinning.** All dependencies use exact versions (`bunfig.toml` sets `exact = true`) and are locked in `bun.lock` and `src/web/bun.lock`. The base image is pinned by digest, and installs use `--frozen-lockfile`.

**No hardcoding.**
- Products, clients and markets are all generated from seeds or loaded from `--data`.
- Every rule derives from the client profile and asset attributes. No rule refers to a client or product ID.
- The test suite runs randomly seeded books and markets on every run.
