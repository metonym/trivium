import { existsSync, statSync } from "node:fs";
import { resolve } from "node:path";

import { nowMs } from "./env.ts";
import { TriviumError } from "./errors.ts";
import {
  byteSize,
  elapsed,
  nothingMeasured,
  type Outcome,
  paintChange,
  SCHEMA_VERSION,
  stoppedFields,
  stoppedLine,
} from "./format.ts";
import { EXIT_INTERRUPTED } from "./live.ts";
import type { ResolvedConfig } from "./load-config.ts";
import {
  contextLine,
  medianRequests,
  requestsLine,
  summarizeMetric,
  throttleLabel,
  valueOf,
} from "./load.ts";
import { type Browser, eachUntilStopped, type Throttle } from "./page.ts";
import { type BuildServer, serveBuild } from "./serve.ts";
import { alternatingOrder, isNoise, median } from "./stats.ts";
import {
  aligned,
  branch,
  closingLine,
  headerRow,
  MISSING,
  NOTE_INDENT,
  type Paint,
  plural,
  type Progress,
  SEPARATOR,
  signed,
  withGutter,
  withNotes,
} from "./terminal.ts";
import { type LoadRun, measureLoad, metricsFor } from "./vitals.ts";

interface CompareInput {
  targets: readonly [string, string];
  cwd: string;
  config: ResolvedConfig;
  browser: Browser;
  throttle: Throttle;
  runs: number;
  repeat: boolean;
  progress: Progress;
  // Serve B's hashed assets with a year-long immutable cache, so
  // `compare dist dist --repeat --immutable` measures that header.
  immutable: boolean;
  // Aborted by Ctrl-C: the load in flight stops, and the result is of
  // the loads that finished, once each side has one.
  signal?: AbortSignal;
}

const HTTP = /^https?:\/\//;

// The gains a win names first: the Core Web Vitals, then the timings
// that lead to them, so a supporting metric's -100% can't crowd out LCP.
const GAIN_ORDER = [
  "lcp",
  "tbt",
  "cls",
  "fcp",
  "ttfb",
  "ready",
  "element",
  "load",
  "longestTask",
];

// Rounded as it prints, so a 0.2 ms difference reads 0, never -0 (-3%).
const shownDelta = (unit: "ms" | "score", delta: number) =>
  unit === "score" ? Number(delta.toFixed(3)) : Math.round(delta);

// `+12 ms (+4%)`; a difference that rounds to 0 has no percent, since
// 0 ms (+3%) would contradict itself.
function changeOf(m: {
  unit: "ms" | "score";
  delta: number | null;
  deltaPercent: number | null;
}): string {
  const delta = shownDelta(m.unit, m.delta ?? 0);
  const pct =
    m.deltaPercent === null || delta === 0
      ? ""
      : ` (${signed(Math.round(m.deltaPercent), String)}%)`;
  return `${signed(delta, (n) => valueOf(m.unit, n))}${pct}`;
}

interface Side {
  name: "A" | "B";
  target: string;
  url: string;
  server?: BuildServer;
}

function openSide(
  name: Side["name"],
  target: string,
  input: CompareInput,
): Side {
  if (HTTP.test(target)) return { name, target, url: target };
  const dir = resolve(input.cwd, target);
  if (!existsSync(dir) || !statSync(dir).isDirectory()) {
    throw new TriviumError(
      "TV_INPUT",
      `trivium compare: ${JSON.stringify(target)} is neither a URL nor a directory: pass a build directory or an http(s) URL`,
    );
  }
  const immutable = name === "B" && input.immutable;
  const server = serveBuild(dir, {
    immutable,
    assetsPath: input.config.assets.path,
  });
  return {
    name,
    target: immutable
      ? `${target} (${input.config.assets.path}* immutable)`
      : target,
    url: server.url,
    server,
  };
}

export async function runCompare(input: CompareInput): Promise<Outcome> {
  const startMs = nowMs();
  const sides: Side[] = [];
  try {
    sides.push(openSide("A", input.targets[0], input));
    sides.push(openSide("B", input.targets[1], input));
    const options = {
      browser: input.browser,
      throttle: input.throttle,
      repeat: input.repeat,
      ...(input.signal !== undefined && { signal: input.signal }),
    };
    // One unrecorded load of each side first, so neither pays for a
    // cold browser.
    const total = 2 * input.runs + 2;
    const warm = await eachUntilStopped(sides.length, (i) => {
      const side = sides[i];
      input.progress.step(
        `warming up ${side?.name ?? ""}${i === 0 ? ", starting the browser" : ""}`,
        i / total,
      );
      return measureLoad(side?.url ?? "", input.config, options);
    });
    const order = alternatingOrder(input.runs);
    const measured = warm.stopped
      ? { runs: [], stopped: true }
      : await eachUntilStopped(order.length, (i) => {
          const side = sides[order[i] ?? 0];
          input.progress.step(
            `load ${i + 1} of ${total - 2}${SEPARATOR}${side?.name ?? ""}`,
            (i + 2) / total,
          );
          return measureLoad(side?.url ?? "", input.config, options);
        });
    const runs: [LoadRun[], LoadRun[]] = [[], []];
    for (const [i, run] of measured.runs.entries()) {
      runs[order[i] ?? 0].push(run);
    }
    if (runs[0].length === 0 || runs[1].length === 0) {
      return nothingMeasured(
        "compare",
        total - 2,
        "load",
        nowMs() - startMs,
        measured.runs.length,
      );
    }
    return report(input, sides, runs, nowMs() - startMs, measured.stopped);
  } finally {
    for (const side of sides) side.server?.stop();
  }
}

function report(
  input: CompareInput,
  sides: readonly Side[],
  [a, b]: readonly [LoadRun[], LoadRun[]],
  elapsedMs: number,
  stopped: boolean,
): Outcome {
  const metrics = metricsFor(input.config).map((metric) => {
    const values = (runs: readonly LoadRun[]) =>
      runs.flatMap((r) => r.vitals[metric.key] ?? []);
    const sa = summarizeMetric(metric, values(a), input.browser);
    const sb = summarizeMetric(metric, values(b), input.browser);
    if (sa.median === null || sb.median === null) {
      return {
        key: metric.key,
        label: metric.label,
        unit: metric.unit,
        a: sa.median,
        b: sb.median,
        delta: null,
        deltaPercent: null,
        noise: null,
        withinNoise: null,
        reason: sa.reason ?? sb.reason ?? "the page reported none",
      };
    }
    const delta = sb.median - sa.median;
    const noise = Math.max(sa.noise ?? 0, sb.noise ?? 0);
    return {
      key: metric.key,
      label: metric.label,
      unit: metric.unit,
      a: sa.median,
      b: sb.median,
      delta,
      deltaPercent: sa.median === 0 ? null : (delta / sa.median) * 100,
      noise,
      withinNoise: isNoise(
        delta,
        noise,
        sa.median,
        metric.unit === "score" ? 0.001 : 1,
      ),
    };
  });
  const total = (runs: readonly LoadRun[]) =>
    median(
      runs.map((r) => Object.values(r.bytesByType).reduce((x, y) => x + y, 0)),
    );
  const transferredBytes = { a: total(a), b: total(b) };
  const requests = { a: medianRequests(a), b: medianRequests(b) };
  const changed = metrics.filter((m) => m.withinNoise === false).length;
  const better = metrics.filter(
    (m) => m.withinNoise === false && (m.delta ?? 0) < 0,
  );
  const worse = changed - better.length;
  const compared = metrics.filter((m) => m.withinNoise !== null).length;
  const visits = input.repeat ? "repeat visits" : "cold loads";
  // Line 1 leads with the verdict in words, since a count of changed
  // metrics doesn't say whether B is better.
  const verdictOf = (paint: Paint) =>
    changed === 0
      ? `No change beyond the noise on ${plural(compared, "metric")}`
      : worse === 0
        ? `${paint.good("B is better")} on ${better.length} of ${plural(compared, "metric")}, worse on none`
        : better.length === 0
          ? `${paint.bad("B is worse")} on ${worse} of ${plural(compared, "metric")}`
          : `B is ${paint.good("better")} on ${better.length} and ${paint.bad("worse")} on ${worse} of ${plural(compared, "metric")}`;
  const headerOf = (paint: Paint) =>
    [
      verdictOf(paint),
      paint.dim(
        contextLine([
          input.browser,
          throttleLabel(input.throttle),
          `median of ${a.length === b.length ? a.length : `${a.length} and ${b.length}`} alternating ${visits} each`,
        ]),
      ),
    ].join("\n");
  return {
    exitCode: stopped ? EXIT_INTERRUPTED : 0,
    json: {
      schemaVersion: SCHEMA_VERSION,
      ok: true,
      command: "compare",
      ...(stopped && stoppedFields(input.runs)),
      a: { target: sides[0]?.target ?? "", url: sides[0]?.url ?? "" },
      b: { target: sides[1]?.target ?? "", url: sides[1]?.url ?? "" },
      browser: input.browser,
      throttle: input.throttle,
      visit: input.repeat ? "repeat" : "cold",
      runs: Math.min(a.length, b.length),
      config: input.config.file ?? null,
      summary: { compared, changed, better: better.length, worse },
      metrics,
      transferredBytes,
      requests,
      elapsedMs,
    },
    text(format, paint) {
      const header = headerOf(paint);
      const done = a.length + b.length;
      const stop = stopped
        ? [stoppedLine(paint, done, 2 * input.runs, "load", elapsedMs)]
        : [];
      const lines = [
        header,
        `A  ${sides[0]?.target ?? ""}`,
        `B  ${sides[1]?.target ?? ""}`,
      ];
      if (format === "agent") {
        for (const m of metrics) {
          if (m.delta === null || m.a === null || m.b === null) {
            lines.push(`${m.label} ${MISSING}: ${m.reason ?? ""}`);
            continue;
          }
          const show = (n: number) => valueOf(m.unit, n);
          lines.push(
            `${m.label} ${show(m.a)} → ${show(m.b)}, ${changeOf(m)} ±${show(m.noise ?? 0)}${m.withinNoise ? ", within the noise" : ""}`,
          );
        }
        lines.push(
          `Transferred ${byteSize(transferredBytes.a)} → ${byteSize(transferredBytes.b)}`,
          `Requests A ${requestsLine(requests.a)}`,
          `Requests B ${requestsLine(requests.b)}`,
          ...stop,
        );
        return lines.join("\n");
      }
      const rows: string[][] = [
        headerRow(paint, ["", "A", "B", "B - A", "noise", ""]),
      ];
      // A reason goes under its row, so it can't widen the table.
      const notes = new Map<number, string[]>();
      // Only a metric that got worse is marked, since it's the one to fix.
      const marks = new Map<number, (text: string) => string>();
      for (const m of metrics) {
        if (m.withinNoise === false && (m.delta ?? 0) > 0) {
          marks.set(rows.length, paint.bad);
        }
        if (m.delta === null || m.a === null || m.b === null) {
          notes.set(rows.length, [
            `${NOTE_INDENT}${paint.dim(`└ ${m.reason ?? ""}`)}`,
          ]);
          rows.push([
            m.label,
            paint.dim(MISSING),
            paint.dim(MISSING),
            "",
            "",
            "",
          ]);
          continue;
        }
        const show = (n: number) => valueOf(m.unit, n);
        rows.push([
          m.label,
          show(m.a),
          show(m.b),
          m.withinNoise
            ? paint.dim(`~${changeOf(m)}`)
            : paintChange(paint, m.delta)(changeOf(m)),
          paint.dim(`±${show(m.noise ?? 0)}`),
          "",
        ]);
      }
      rows.push(
        [
          "Transferred",
          byteSize(transferredBytes.a),
          byteSize(transferredBytes.b),
          "",
          "",
          "",
        ],
        ["Requests", "", "", "", "", ""],
        ...(
          [
            ["downloaded", "network"],
            ["revalidated", "revalidated"],
            ["from cache", "cache"],
          ] as const
        ).map(([label, key], i, all) => [
          paint.dim(`${branch(i, all.length)}${label}`),
          paint.dim(String(requests.a[key])),
          paint.dim(String(requests.b[key])),
          "",
          "",
          "",
        ]),
      );
      lines.push(
        "",
        ...withNotes(withGutter(aligned(rows, [1, 2, 3, 4]), marks), notes),
        "",
        paint.dim(
          "~ within twice the run-to-run noise (median absolute deviation),",
        ),
        paint.dim("  under 2%, or too small to show"),
        "",
        // A clean win names its two biggest gains; a stopped run says
        // only how far it got.
        ...stop,
      );
      if (!stopped) {
        lines.push(
          worse === 0 && better.length > 0
            ? closingLine(
                paint,
                `B improves: ${[...better]
                  .sort(
                    (x, y) =>
                      GAIN_ORDER.indexOf(x.key) - GAIN_ORDER.indexOf(y.key),
                  )
                  .slice(0, 2)
                  .map((m) => `${m.label} ${changeOf(m)}`)
                  .join(SEPARATOR)}`,
                `measured in ${elapsed(elapsedMs)}`,
              )
            : closingLine(
                paint,
                `measured in ${elapsed(elapsedMs)}`,
                `${2 * input.runs + 2} loads, A and B alternating`,
              ),
        );
      }
      return lines.join("\n");
    },
  };
}
