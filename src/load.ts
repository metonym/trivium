import {
  type BudgetCheck,
  type BudgetLimits,
  checkBudget,
  failsBudget,
} from "./budget.ts";
import { nowMs } from "./env.ts";
import {
  byteSize,
  elapsed,
  ms,
  nothingMeasured,
  type Outcome,
  paintRating,
  ratingLabel,
  SCHEMA_VERSION,
  stoppedFields,
  stoppedLine,
} from "./format.ts";
import { EXIT_INTERRUPTED } from "./live.ts";
import type { ResolvedConfig } from "./load-config.ts";
import { type Browser, eachUntilStopped, type Throttle } from "./page.ts";
import { median, medianAbsoluteDeviation } from "./stats.ts";
import {
  aligned,
  branch,
  closingLine,
  failLine,
  headerRow,
  MISSING,
  NOTE_INDENT,
  type Paint,
  plural,
  type Progress,
  SEPARATOR,
  withGutter,
  withNotes,
} from "./terminal.ts";
import {
  type LoadRun,
  measureLoad,
  type Metric,
  metricsFor,
  type Rating,
  ratingOf,
  type Requests,
  unavailableReason,
} from "./vitals.ts";

interface LoadInput {
  url: string;
  config: ResolvedConfig;
  browser: Browser;
  throttle: Throttle;
  runs: number;
  repeat: boolean;
  // Limits the medians are held to; empty when none is set.
  budget: BudgetLimits;
  progress: Progress;
  // Aborted by Ctrl-C: the load in flight stops, and the result is of
  // the loads that finished.
  signal?: AbortSignal;
}

interface MetricSummary {
  key: string;
  label: string;
  unit: Metric["unit"];
  median: number | null;
  noise: number | null;
  samples: number;
  rating?: Rating;
  // Why there's no value: the browser can't measure it, or the page
  // never reported it.
  reason?: string;
}

export function summarizeMetric(
  metric: Metric,
  values: readonly number[],
  browser: Browser,
): MetricSummary {
  const reason =
    unavailableReason(browser, metric.key) ??
    (values.length === 0 ? "the page reported none" : undefined);
  const rating = values.length
    ? ratingOf(metric.key, median(values))
    : undefined;
  return {
    key: metric.key,
    label: metric.label,
    unit: metric.unit,
    median: values.length ? median(values) : null,
    noise: values.length ? medianAbsoluteDeviation(values) : null,
    samples: values.length,
    ...(rating !== undefined && { rating }),
    ...(reason !== undefined && { reason }),
  };
}

// LCP, CLS and TBT lead the output, since the verdict comes before the
// detail (cli.md); TBT stands in for INP, which a load can't measure.
function verdictOf(
  metrics: readonly MetricSummary[],
  paint: Paint,
  human: boolean,
): string {
  return ["lcp", "cls", "tbt"]
    .flatMap((key) => metrics.filter((m) => m.key === key))
    .map((m) =>
      m.median === null
        ? `${m.label} ${paint.dim(MISSING)}`
        : `${m.label} ${valueOf(m.unit, m.median)} ${paintRating(paint, m.rating)(human ? ratingLabel(m.rating) : (m.rating ?? ""))}`.trimEnd(),
    )
    .join(SEPARATOR);
}

// Where, in what and how many go on their own line, so the verdict
// above it stays within 80 columns.
export function contextLine(parts: readonly string[]): string {
  return parts.filter(Boolean).join(SEPARATOR);
}

// The bytes by type, without the empty ones: a favicon's 404 is noise.
function transferredDetail(bytesByType: Record<string, number>): string {
  return (
    Object.entries(bytesByType)
      .filter(([, bytes]) => bytes > 0)
      .map(([type, bytes]) => `${type} ${byteSize(bytes)}`)
      .join(", ") || "nothing"
  );
}

export const valueOf = (unit: Metric["unit"], value: number): string =>
  unit === "score" ? value.toFixed(3) : ms(value);

export const requestsLine = (r: Requests): string =>
  `${r.network} downloaded, ${r.revalidated} revalidated (304), ${r.cache} from cache`;

export const medianRequests = (runs: readonly LoadRun[]): Requests => ({
  network: median(runs.map((r) => r.requests.network)),
  revalidated: median(runs.map((r) => r.requests.revalidated)),
  cache: median(runs.map((r) => r.requests.cache)),
});

function medianBytesByType(runs: readonly LoadRun[]): Record<string, number> {
  const types = [
    ...new Set(runs.flatMap((r) => Object.keys(r.bytesByType))),
  ].sort();
  return Object.fromEntries(
    types.map((type) => [
      type,
      median(runs.map((r) => r.bytesByType[type] ?? 0)),
    ]),
  );
}

// LCP and CLS are the Core Web Vitals a load measures; TBT stands in
// for INP, which needs interactions.
function allVitalsGood(metrics: readonly MetricSummary[]): boolean {
  return ["lcp", "cls", "tbt"].every((key) =>
    metrics.some((m) => m.key === key && m.rating === "good"),
  );
}

const limitOf = (check: BudgetCheck, value: number): string =>
  check.unit === "bytes" ? byteSize(value) : valueOf(check.unit, value);

const VERDICT_WORDS = {
  within: "within",
  near: "within noise of",
  over: "over",
  unmeasured: "not measured for",
} as const;

// One line per limit: the median, the verdict and the limit, so a CI log
// says which limit failed and by how much.
function budgetAgentLine(check: BudgetCheck): string {
  const value =
    check.value === null
      ? MISSING
      : `${limitOf(check, check.value)}${check.noise ? ` ±${limitOf(check, check.noise)}` : ""}`;
  const why = check.reason === undefined ? "" : `: ${check.reason}`;
  return `Budget ${check.label} ${value} ${VERDICT_WORDS[check.verdict]} ${limitOf(check, check.limit)}${why}`;
}

// A reason goes under its row, as in the metrics table, so a long one
// can't push the table past 80 columns.
function budgetLines(budget: readonly BudgetCheck[], paint: Paint): string[] {
  if (budget.length === 0) return [];
  const marks = new Map<number, (text: string) => string>();
  const notes = new Map<number, string[]>();
  const rows = budget.map((check, i) => {
    const verdictPaint = failsBudget(check)
      ? paint.bad
      : check.verdict === "near"
        ? paint.warn
        : paint.good;
    if (failsBudget(check)) marks.set(i + 1, paint.bad);
    if (check.reason !== undefined) {
      notes.set(i + 1, [`${NOTE_INDENT}${paint.dim(`└ ${check.reason}`)}`]);
    }
    return [
      check.label,
      check.value === null ? paint.dim(MISSING) : limitOf(check, check.value),
      verdictPaint(VERDICT_WORDS[check.verdict]),
      limitOf(check, check.limit),
    ];
  });
  return [
    ...withNotes(
      withGutter(
        aligned([headerRow(paint, ["Budget", "", "", ""]), ...rows], [1, 3]),
        marks,
      ),
      notes,
    ),
    "",
  ];
}

export const throttleLabel = (throttle: Throttle): string =>
  throttle === "none" ? "no throttling" : `${throttle} throttling`;

export async function runLoad(input: LoadInput): Promise<Outcome> {
  const startMs = nowMs();
  const { runs, stopped } = await eachUntilStopped<LoadRun>(
    input.runs,
    (i, done) => {
      const lcps = done.flatMap((r) => r.vitals.lcp ?? []);
      input.progress.step(
        i === 0
          ? `load 1 of ${input.runs}, starting the browser`
          : `load ${i + 1} of ${input.runs}${lcps.length > 0 ? `${SEPARATOR}LCP so far ${ms(median(lcps))}` : ""}`,
        i / input.runs,
      );
      return measureLoad(input.url, input.config, {
        browser: input.browser,
        throttle: input.throttle,
        repeat: input.repeat,
        ...(input.signal !== undefined && { signal: input.signal }),
      });
    },
  );
  const visitNoun = input.repeat ? "repeat visit" : "load";
  if (runs.length === 0) {
    return nothingMeasured("load", input.runs, visitNoun, nowMs() - startMs);
  }
  const metrics = metricsFor(input.config).map((metric) =>
    summarizeMetric(
      metric,
      runs.flatMap((r) => r.vitals[metric.key] ?? []),
      input.browser,
    ),
  );
  const bytesByType = medianBytesByType(runs);
  const transferredBytes = Object.values(bytesByType).reduce(
    (a, b) => a + b,
    0,
  );
  const requests = medianRequests(runs);
  const budget = checkBudget(
    input.budget,
    metrics,
    bytesByType,
    transferredBytes,
  );
  const overBudget = budget.filter(failsBudget);
  const visit = input.repeat ? "repeat visit" : "cold load";
  const elapsedMs = nowMs() - startMs;
  const headerOf = (paint: Paint, human: boolean) =>
    [
      verdictOf(metrics, paint, human),
      paint.dim(
        contextLine([
          input.url,
          input.browser,
          throttleLabel(input.throttle),
          `median of ${plural(runs.length, visit)}`,
        ]),
      ),
    ].join("\n");
  const transferred = transferredDetail(bytesByType);
  return {
    exitCode: stopped ? EXIT_INTERRUPTED : overBudget.length > 0 ? 1 : 0,
    json: {
      schemaVersion: SCHEMA_VERSION,
      ok: overBudget.length === 0,
      command: "load",
      ...(stopped && stoppedFields(input.runs)),
      url: input.url,
      browser: input.browser,
      throttle: input.throttle,
      visit: input.repeat ? "repeat" : "cold",
      runs: runs.length,
      config: input.config.file ?? null,
      metrics,
      bytesByType,
      transferredBytes,
      requests,
      budget,
      elapsedMs,
    },
    text(format, paint) {
      const header = headerOf(paint, format === "human");
      const stop = stopped
        ? [stoppedLine(paint, runs.length, input.runs, visitNoun, elapsedMs)]
        : [];
      if (format === "agent") {
        return [
          header,
          ...metrics.map((m) =>
            m.median === null
              ? `${m.label} ${MISSING}: ${m.reason ?? ""}`
              : `${m.label} ${valueOf(m.unit, m.median)}${m.samples < 2 ? "" : ` ±${valueOf(m.unit, m.noise ?? 0)}`}${m.rating ? ` ${m.rating}` : ""}`,
          ),
          `Transferred ${byteSize(transferredBytes)} (${transferred})`,
          `Requests ${requestsLine(requests)}`,
          ...budget.map(budgetAgentLine),
          ...stop,
        ].join("\n");
      }
      // A reason goes under its row, so a long one can't push the table
      // past 80 columns.
      const notes = new Map<number, string[]>();
      const marks = new Map<number, (text: string) => string>();
      const rows = metrics.map((m, i) => {
        if (m.rating !== undefined && m.rating !== "good") {
          marks.set(i, paintRating(paint, m.rating));
        }
        if (m.median === null) {
          notes.set(i, [`${NOTE_INDENT}${paint.dim(`└ ${m.reason ?? ""}`)}`]);
          return [m.label, paint.dim(MISSING), "", ""];
        }
        return [
          m.label,
          valueOf(m.unit, m.median),
          // Noise needs two runs.
          m.samples < 2 ? "" : paint.dim(`±${valueOf(m.unit, m.noise ?? 0)}`),
          paintRating(paint, m.rating)(ratingLabel(m.rating)),
        ];
      });
      // One row per type, so each size lines up under the total.
      const types = Object.entries(bytesByType).filter(([, size]) => size > 0);
      rows.push(["Transferred", byteSize(transferredBytes), "", ""]);
      for (const [i, [type, size]] of types.entries()) {
        rows.push([
          paint.dim(`${branch(i, types.length)}${type}`),
          paint.dim(byteSize(size)),
          "",
          "",
        ]);
      }
      const answered = [
        ["downloaded", requests.network],
        ["revalidated", requests.revalidated],
        ["from cache", requests.cache],
      ] as const;
      rows.push([
        "Requests",
        String(requests.network + requests.revalidated + requests.cache),
        "",
        "",
      ]);
      for (const [i, [label, count]] of answered.entries()) {
        rows.push([
          paint.dim(`${branch(i, answered.length)}${label}`),
          paint.dim(String(count)),
          "",
          "",
        ]);
      }
      return [
        header,
        "",
        ...withNotes(withGutter(aligned(rows, [1, 2]), marks), notes),
        "",
        ...budgetLines(budget, paint),
        // Success said in words, when every Core Web Vital was measured
        // and each is good; a stopped run says only how far it got.
        ...stop,
        ...(stopped
          ? []
          : [
              overBudget.length > 0
                ? failLine(
                    paint,
                    `${overBudget.length} over budget`,
                    `measured in ${elapsed(elapsedMs)}${SEPARATOR}${plural(input.runs, visitNoun)}`,
                  )
                : allVitalsGood(metrics)
                  ? closingLine(
                      paint,
                      "Vitals pass",
                      `measured in ${elapsed(elapsedMs)}${SEPARATOR}${plural(input.runs, visitNoun)}`,
                    )
                  : closingLine(
                      paint,
                      `measured in ${elapsed(elapsedMs)}`,
                      plural(input.runs, visitNoun),
                    ),
            ]),
      ].join("\n");
    },
  };
}
