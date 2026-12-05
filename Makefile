# One command: `make run` — builds both images and runs the full 50-client, 2-year
# simulation on the sample evaluation data, then serves the dashboard.
SHELL := /bin/bash
.DEFAULT_GOAL := run

SEED ?= 42
STRESS ?= 1
ADVERSARIAL ?= 0

.PHONY: run up down sim adversarial test test-docker check bench typecheck install dev-api dev-web gen-sample clean

run: ## Build + run API (sim at boot) and dashboard → http://localhost:3000
	SEED=$(SEED) STRESS=$(STRESS) ADVERSARIAL=$(ADVERSARIAL) docker compose up --build

up: ## Same as run, detached
	SEED=$(SEED) STRESS=$(STRESS) ADVERSARIAL=$(ADVERSARIAL) docker compose up --build -d

down:
	docker compose down

sim: ## Headless run in a container: prints the invariant report, exits 1 on any violation
	docker build --target api -t autopilot-api:local .
	docker run --rm autopilot-api:local bun run src/cli/run.ts --seed $(SEED) --stress $(STRESS)

adversarial: ## Headless run with the adversary agent at high intensity
	docker build --target api -t autopilot-api:local .
	docker run --rm autopilot-api:local bun run src/cli/run.ts --adversarial --stress 2 --intensity 6

test-docker: ## Full test suite inside the pinned image
	docker build --target test .

# ── local (needs bun 1.3.14) ────────────────────────────────────────────────
install:
	bun install --frozen-lockfile
	cd src/web && bun install --frozen-lockfile

test:
	bun test

typecheck:
	bun run typecheck

check: typecheck test ## Everything CI runs: types, tests, web build and its first-view size budget
	cd src/web && bun run typecheck && bun --bun next build && bun run check:size

bench: ## Robustness sweep (20 seeds × stress × adversary) + scaling → out/bench.json
	bun run src/cli/bench.ts

gen-sample:
	bun run src/cli/gen-sample.ts

dev-api:
	bun --watch src/server/index.ts

dev-web:
	cd src/web && API_URL=http://localhost:3001 bun --bun next dev

clean:
	rm -rf out src/web/.next
