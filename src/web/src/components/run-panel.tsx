"use client";

/** The form that starts a new simulation run from the overview page. */

import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { RUN_LIMITS, type RunSummary } from "@contracts/api";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { post } from "@/lib/api";
import { Panel, Status } from "./bits";

const range = (key: keyof typeof RUN_LIMITS) => `${RUN_LIMITS[key].min.toLocaleString()} to ${RUN_LIMITS[key].max.toLocaleString()}`;

const FIELDS = [
  { key: "seed", label: "Seed", hint: "market path" },
  { key: "clients", label: "Clients", hint: `${range("clients")}, generated book only` },
  { key: "days", label: "Trading days", hint: range("days") },
  { key: "stress", label: "Stress", hint: `${range("stress")}, crash and crisis intensity` },
] as const;

type FieldKey = (typeof FIELDS)[number]["key"];

/** Re-runs the whole multi-agent simulation on the server, then refreshes every page's data. */
export function RunPanel({ initialSeed }: { initialSeed: number }) {
  const queryClient = useQueryClient();
  const [values, setValues] = useState<Record<FieldKey, string>>({ seed: String(initialSeed), clients: "50", days: "504", stress: "1" });
  const [adversarial, setAdversarial] = useState(false);
  const [generated, setGenerated] = useState(false);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);

  async function run() {
    setBusy(true);
    setResult(null);
    try {
      const s = await post<RunSummary>("/run", {
        seed: Number(values.seed),
        clients: Number(values.clients),
        days: Number(values.days),
        stress: Number(values.stress),
        adversarial,
        data: generated ? "generated" : "sample",
      });
      const verdict = s.invariants.passed ? "all invariants hold" : "invariant violations found";
      setResult({ ok: s.invariants.passed, text: `Run ${s.runId} finished in ${(s.timing.totalMs / 1000).toFixed(1)} s: ${verdict}.` });
      await queryClient.invalidateQueries();
    } catch (e) {
      setResult({ ok: false, text: (e as Error).message });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Panel title="Scenario settings" description="Runs every agent again on the server. A new seed gives an unseen market; a generated book gives unseen clients.">
      <form
        className="flex flex-wrap items-start gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          void run();
        }}
      >
        {FIELDS.map((f) => (
          <div key={f.key} className="space-y-1">
            <Label htmlFor={`run-${f.key}`} className="text-xs text-muted-foreground">
              {f.label}
            </Label>
            <Input
              id={`run-${f.key}`}
              className="num h-11 w-32 sm:h-8"
              inputMode="decimal"
              value={values[f.key]}
              disabled={f.key === "clients" && !generated}
              onChange={(e) => setValues((v) => ({ ...v, [f.key]: e.target.value }))}
              aria-describedby={`run-${f.key}-hint`}
            />
            <div id={`run-${f.key}-hint`} className="max-w-32 text-[11px] text-muted-foreground">
              {f.hint}
            </div>
          </div>
        ))}
        <div className="flex flex-col gap-3 pt-5">
          <label className="flex min-h-11 items-center gap-2 text-sm sm:min-h-0">
            <Switch checked={generated} onCheckedChange={setGenerated} /> Generated client book
          </label>
          <label className="flex min-h-11 items-center gap-2 text-sm sm:min-h-0">
            <Switch checked={adversarial} onCheckedChange={setAdversarial} /> Adversary attacks
          </label>
        </div>
        <Button type="submit" disabled={busy} className="mt-5 h-11 sm:h-8">
          {busy ? "Running scenario…" : "Run scenario"}
        </Button>
      </form>
      <div aria-live="polite" className="mt-3 min-h-5">
        {result ? <Status kind={result.ok ? "good" : "critical"}>{result.text}</Status> : null}
      </div>
    </Panel>
  );
}
