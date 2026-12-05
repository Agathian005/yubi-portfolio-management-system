import type { ClientRow, RunSummary } from "../contracts/api";
import type { SimConfig } from "../engine/sim/config";
import { Simulation } from "../engine/sim/simulation";

/** A run was requested while another is still in progress (the API answers 409). */
export class BusyError extends Error {
  constructor() {
    super("a simulation is already running");
    this.name = "BusyError";
  }
}

/** A finished run, kept in memory so every API request reads the same results. */
export interface Run {
  sim: Simulation;
  summary: RunSummary;
  clients: ClientRow[];
  /** A finished run never changes, so a response body is serialized once and reused. */
  json(key: string, build: () => unknown): string;
}

/**
 * Holds the latest completed run. Simulations are CPU-bound and synchronous, so
 * a single in-flight guard is enough on Bun's single-threaded event loop; a
 * request that arrives mid-run gets 409 instead of queueing.
 */
export class RunStore {
  private current: Run | null = null;
  private running = false;

  constructor(private readonly baseConfig: Partial<SimConfig>) {}

  /**
   * Run a simulation with these settings and make it the latest run. Throws BusyError if one is already running;
   * runs are synchronous, so the server takes one at a time.
   */
  run(overrides: Partial<SimConfig> = {}): RunSummary {
    if (this.running) throw new BusyError();
    this.running = true;
    try {
      const sim = new Simulation({ ...this.baseConfig, ...overrides });
      const { summary, clients } = sim.run();
      const bodies = new Map<string, string>();
      const json = (key: string, build: () => unknown) => {
        let body = bodies.get(key);
        if (body === undefined) bodies.set(key, (body = JSON.stringify(build())));
        return body;
      };
      this.current = { sim, summary, clients, json };
      return summary;
    } finally {
      this.running = false;
    }
  }

  /** The most recent finished run, or null before the first. */
  get latest(): Run | null {
    return this.current;
  }

  /** True while a run is in progress. */
  get busy(): boolean {
    return this.running;
  }
}
