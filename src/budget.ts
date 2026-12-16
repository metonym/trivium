// Limits a load is held to, from `--budget` or the config's `budget`, and
// the check of a load's medians against them.

import type { BudgetKey } from "./config.ts";
import { TriviumError } from "./errors.ts";
import { didYouMean } from "./suggest.ts";

type Unit = "ms" | "score" | "bytes";

type ByteKey = "html" | "js" | "css" | "font" | "image";

// Kept here, not read from vitals.ts, so the config's loader can check a
// budget without loading the browser code; `satisfies` holds the keys
// to BudgetKey.
const METRIC_UNITS: Record<string, Unit> = {
  ttfb: "ms",
  fcp: "ms",
  lcp: "ms",
  cls: "score",
  tbt: "ms",
  longestTask: "ms",
  ready: "ms",
  element: "ms",
  load: "ms",
} satisfies Record<Exclude<BudgetKey, ByteKey | "total">, Unit>;

// Short names for the resource types the browser reports, since a budget
// is typed by hand: js=60kB, not Script=60kB.
const BYTE_TYPES: Record<string, string> = {
  html: "Document",
  js: "Script",
  css: "Stylesheet",
  font: "Font",
  image: "Image",
} satisfies Record<ByteKey, string>;

const TOTAL = "total";

const BUDGET_KEYS = [
  ...Object.keys(METRIC_UNITS),
  ...Object.keys(BYTE_TYPES),
  TOTAL,
];

const unitOf = (key: string): Unit => METRIC_UNITS[key] ?? "bytes";

const SCALE: Record<Unit, Record<string, number>> = {
  ms: { "": 1, ms: 1, s: 1000 },
  score: { "": 1 },
  bytes: { "": 1, b: 1, kb: 1000, mb: 1_000_000 },
};

const EXAMPLE: Record<Unit, string> = {
  ms: "a time, such as 2.5s or 200ms",
  score: "a score, such as 0.1",
  bytes: "a size, such as 60kB or 1.2MB",
};

const LIMIT = /^(\d+(?:\.\d+)?)\s*([a-z]*)$/i;

/** Each budgeted key's limit, in milliseconds, a score, or bytes. */
export type BudgetLimits = ReadonlyMap<string, number>;

// Problems are collected, not thrown, so one run names every bad entry.
function limitOf(
  key: string,
  value: unknown,
  problems: string[],
  where: string,
): number | undefined {
  if (!BUDGET_KEYS.includes(key)) {
    problems.push(
      `${where}unknown budget key "${key}"${didYouMean(key, BUDGET_KEYS, (k) => `"${k}"`)}`,
    );
    return undefined;
  }
  const unit = unitOf(key);
  if (typeof value === "number" && Number.isFinite(value) && value >= 0) {
    return value;
  }
  const match = typeof value === "string" ? LIMIT.exec(value.trim()) : null;
  const scale = SCALE[unit][match?.[2]?.toLowerCase() ?? ""];
  if (match === null || scale === undefined) {
    problems.push(
      `${where}${key} takes ${EXAMPLE[unit]}, not ${JSON.stringify(value)}`,
    );
    return undefined;
  }
  return Number(match[1]) * scale;
}

export function parseBudgetFlag(text: string): BudgetLimits {
  const limits = new Map<string, number>();
  const problems: string[] = [];
  for (const entry of text.split(",")) {
    const eq = entry.indexOf("=");
    if (eq === -1) {
      problems.push(
        `--budget takes key=limit pairs, such as lcp=2.5s, not ${JSON.stringify(entry)}`,
      );
      continue;
    }
    const key = entry.slice(0, eq).trim();
    const limit = limitOf(key, entry.slice(eq + 1), problems, "");
    if (limit !== undefined) limits.set(key, limit);
  }
  if (problems.length > 0) {
    throw new TriviumError(
      "TV_USAGE",
      `trivium load: ${problems.join("; ")}; see trivium load --help`,
    );
  }
  return limits;
}

export function parseBudgetConfig(
  raw: unknown,
  problems: string[],
): BudgetLimits {
  const limits = new Map<string, number>();
  if (raw === undefined) return limits;
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    problems.push(
      'budget: expected an object of limits, such as { lcp: "2.5s" }',
    );
    return limits;
  }
  for (const [key, value] of Object.entries(raw)) {
    const limit = limitOf(key, value, problems, "budget: ");
    if (limit !== undefined) limits.set(key, limit);
  }
  return limits;
}

/** How a median stands against its limit. */
export type BudgetVerdict = "within" | "near" | "over" | "unmeasured";

export interface BudgetCheck {
  key: string;
  label: string;
  unit: Unit;
  limit: number;
  value: number | null;
  noise: number | null;
  verdict: BudgetVerdict;
  reason?: string;
}

interface MeasuredMetric {
  key: string;
  label: string;
  median: number | null;
  noise: number | null;
  reason?: string;
}

// A median fails only when its whole noise band, median ± noise, is over
// the limit, as `compare` calls a change only past the noise: a limit
// inside the band is "near", a pass that says it could go either way.
function verdictOf(value: number, noise: number, limit: number): BudgetVerdict {
  if (value - noise > limit) return "over";
  if (value + noise > limit) return "near";
  return "within";
}

// In the limits' order, so the output reads as the budget was written.
export function checkBudget(
  limits: BudgetLimits,
  metrics: readonly MeasuredMetric[],
  bytesByType: Readonly<Record<string, number>>,
  transferredBytes: number,
): BudgetCheck[] {
  const checks: BudgetCheck[] = [];
  for (const [key, limit] of limits) {
    const unit = unitOf(key);
    if (unit === "bytes") {
      const type = BYTE_TYPES[key];
      const value =
        type === undefined ? transferredBytes : (bytesByType[type] ?? 0);
      checks.push({
        key,
        label: type ?? "Transferred",
        unit,
        limit,
        value,
        noise: null,
        verdict: verdictOf(value, 0, limit),
      });
      continue;
    }
    const metric = metrics.find((m) => m.key === key);
    if (metric?.median == null) {
      // A limit it couldn't check fails, so a budget never passes on a
      // metric the run didn't measure.
      checks.push({
        key,
        label: metric?.label ?? key,
        unit,
        limit,
        value: null,
        noise: null,
        verdict: "unmeasured",
        reason: metric?.reason ?? "this load doesn't measure it",
      });
      continue;
    }
    checks.push({
      key,
      label: metric.label,
      unit,
      limit,
      value: metric.median,
      noise: metric.noise,
      verdict: verdictOf(metric.median, metric.noise ?? 0, limit),
    });
  }
  return checks;
}

export const failsBudget = (check: BudgetCheck): boolean =>
  check.verdict === "over" || check.verdict === "unmeasured";
