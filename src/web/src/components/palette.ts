import type { RegimeName } from "@contracts/api";

// Colour roles only, kept apart from the chart code so pages can use them
// without pulling Recharts into their first view.

/** Categorical series slots, assigned in this order and never cycled (validated for colour-vision deficiency). */
export const SERIES = ["var(--chart-1)", "var(--chart-2)", "var(--chart-3)", "var(--chart-4)", "var(--chart-5)"] as const;

/** Background shading for non-calm market regimes: a grey wash for stress, a pale red for crisis. */
export const REGIME_FILL: Record<Exclude<RegimeName, "CALM">, string> = { STRESSED: "#e6eae7", CRISIS: "#f6dcd8" };

/** Reference lines (zero return, index base) and value labels drawn inside charts. */
export const CHART_INK = "var(--graphite)";
