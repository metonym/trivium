import { nowMs } from "./env.ts";
import { TriviumError } from "./errors.ts";
import {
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
import { contextLine, throttleLabel } from "./load.ts";
import {
  afterInteraction,
  type Browser,
  eachUntilStopped,
  eventTimingsReported,
  type Throttle,
  waitFor,
  withPage,
} from "./page.ts";
import { median, medianAbsoluteDeviation } from "./stats.ts";
import {
  aligned,
  closingLine,
  headerRow,
  NOTE_INDENT,
  type Paint,
  plural,
  type Progress,
  SEPARATOR,
  truncateWords,
  withGutter,
  withNotes,
} from "./terminal.ts";
import { ratingOf, readyExpression, readyName } from "./vitals.ts";

// Event Timing reports no event under 16 ms, so 0 means "too quick to
// be reported", never "instant".
const EVENT_THRESHOLD_MS = 16;
// A step label's width in the human format, so the table fits 80
// columns; the config and --json keep it whole.
const LABEL_MAX = 32;
const latency = (valueMs: number) =>
  valueMs < EVENT_THRESHOLD_MS ? `<${EVENT_THRESHOLD_MS} ms` : ms(valueMs);

// Noise needs two runs, and a value too quick to report has none.
const withNoise = (valueMs: number, noiseMs: number, runs: number) =>
  runs < 2 || valueMs < EVENT_THRESHOLD_MS
    ? latency(valueMs)
    : `${latency(valueMs)} ±${ms(noiseMs)}`;

interface InteractionsInput {
  url: string;
  config: ResolvedConfig;
  browser: Browser;
  throttle: Throttle;
  runs: number;
  // Start at the ready mark instead of once the page settles. INP doesn't
  // count waiting for a lazy chunk, so an early click can score better
  // while showing a spinner: the loader column shows it.
  early: boolean;
  progress: Progress;
  // Aborted by Ctrl-C: the run in flight stops, and the result is of the
  // runs that finished.
  signal?: AbortSignal;
}

// Latency per interaction is the longest Event Timing entry sharing its
// interactionId, since one input fires several events. Every layout shift
// counts, input-driven ones too: CLS skips those within 500 ms of input,
// but content that jumps after a click still jumped.
const observer = (loaders: readonly string[]) => `
  window.__interactions = new Map();
  try {
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) {
        if (!e.interactionId) continue;
        const prev = window.__interactions.get(e.interactionId);
        if (!prev || e.duration > prev.duration) window.__interactions.set(e.interactionId, { start: e.startTime, duration: e.duration });
      }
    }).observe({ type: "event", durationThreshold: ${EVENT_THRESHOLD_MS}, buffered: true });
  } catch {}
  window.__shifts = [];
  // The nearest element with an id or class: a moved text node names its line's container.
  // Without one within four levels, the element itself, by tag.
  const label = (n) => {
    const start = n?.nodeType === 1 ? n : n?.parentElement;
    let el = start;
    for (let up = 0; el && !el.id && !el.classList.length && up < 4; up++) el = el.parentElement;
    if (!el || (!el.id && !el.classList.length)) el = start;
    if (!el) return "?";
    const name = el.id ? "#" + el.id : el.classList.length ? "." + el.classList[0] : "";
    return el.localName + name + (n.nodeType === 3 ? " (text)" : "");
  };
  const area = (s) => s.previousRect.width * s.previousRect.height;
  try {
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) {
        const moved = [...e.sources].sort((a, b) => area(b) - area(a))[0];
        // A node removed since has no element: describe its box instead.
        const where = moved?.node ? label(moved.node) : moved
          ? "(removed) " + Math.round(moved.previousRect.width) + "x" + Math.round(moved.previousRect.height) + " at y " + Math.round(moved.previousRect.y) + " → " + Math.round(moved.currentRect.y)
          : "?";
        window.__shifts.push([e.startTime, e.value, where]);
      }
    }).observe({ type: "layout-shift", buffered: true });
  } catch {}
  window.__loaders = { spans: [], since: null };
  const selectors = ${JSON.stringify(loaders)};
  if (selectors.length) {
    const l = window.__loaders;
    const shown = () => selectors.some((s) => [...document.querySelectorAll(s)].some((el) => el.getClientRects().length > 0));
    const update = () => {
      const on = shown();
      if (on && l.since === null) l.since = performance.now();
      else if (!on && l.since !== null) { l.spans.push([l.since, performance.now()]); l.since = null; }
    };
    new MutationObserver(update).observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ["class", "style", "hidden", "aria-busy"] });
    update();
  }
`;

const COLLECT = `(() => {
  const l = window.__loaders;
  const now = performance.now();
  return {
    entries: [...window.__interactions.values()],
    shifts: window.__shifts,
    spans: l.since === null ? l.spans : [...l.spans, [l.since, now]],
    now,
  };
})()`;

interface Collected {
  entries: { start: number; duration: number }[];
  shifts: [number, number, string][];
  spans: [number, number][];
  now: number;
}

// Entries arrive after the next step starts, so each is matched to the
// step whose input came before it, once all are in: read per step, a
// late entry counts for the next one.
export function assignToSteps<T>(
  items: readonly T[],
  timeOf: (item: T) => number,
  startsMs: readonly number[],
  endMs: number,
): T[][] {
  return startsMs.map((from, i) => {
    const to = startsMs[i + 1] ?? endMs;
    return items.filter((item) => timeOf(item) >= from && timeOf(item) < to);
  });
}

const overlapMs = (
  spans: readonly [number, number][],
  from: number,
  to: number,
): number =>
  spans.reduce(
    (sum, [a, b]) => sum + Math.max(0, Math.min(b, to) - Math.max(a, from)),
    0,
  );

interface StepRun {
  latencyMs: number;
  loaderMs: number;
  shift: number;
  movers: [string, number][];
}

interface Run {
  steps: StepRun[];
  inpMs: number;
  loaderBeforeFirstMs: number;
}

const runOnce = (input: InteractionsInput): Promise<Run> =>
  withPage(
    {
      browser: input.browser,
      throttle: input.throttle,
      initScript: observer(input.config.loaders),
    },
    async (page) => {
      await page.navigate(input.url);
      await waitFor(
        page.view,
        readyExpression(input.config),
        readyName(input.config),
      );
      // Like a person reading first, while idle-time work settles.
      if (!input.early) await page.settle();
      const startsMs: number[] = [];
      for (const step of input.config.steps) {
        startsMs.push(await page.view.evaluate<number>("performance.now()"));
        try {
          await step.run(page.view);
        } catch (error) {
          const message =
            error instanceof Error ? error.message : String(error);
          throw new TriviumError(
            "TV_CONFIG",
            `trivium interactions: step ${JSON.stringify(step.label)} failed: ${message}: check its selector in the config`,
            { cause: error },
          );
        }
        await afterInteraction(page);
      }
      await page.settle({ quietMs: 300 });
      await eventTimingsReported(page);
      const r = await page.view.evaluate<Collected>(COLLECT);
      const entries = assignToSteps(r.entries, (e) => e.start, startsMs, r.now);
      const shifts = assignToSteps(r.shifts, ([t]) => t, startsMs, r.now);
      const steps = startsMs.map((from, i): StepRun => {
        const to = startsMs[i + 1] ?? r.now;
        const durations = (entries[i] ?? []).map((e) => e.duration);
        const inStep = shifts[i] ?? [];
        return {
          latencyMs: durations.length ? Math.max(...durations) : 0,
          loaderMs: overlapMs(r.spans, from, to),
          shift: inStep.reduce((sum, [, v]) => sum + v, 0),
          movers: inStep.map(([, v, where]) => [where, v]),
        };
      });
      return {
        steps,
        // Under 50 interactions, INP is the worst one.
        inpMs: r.entries.length
          ? Math.max(...r.entries.map((e) => e.duration))
          : 0,
        loaderBeforeFirstMs: overlapMs(r.spans, 0, startsMs[0] ?? r.now),
      };
    },
    input.signal,
  );

export async function runInteractions(
  input: InteractionsInput,
): Promise<Outcome> {
  if (input.config.steps.length === 0) {
    throw new TriviumError(
      "TV_CONFIG",
      `trivium interactions: no steps to run: add steps to ${input.config.file ?? "trivium.config.ts"}`,
    );
  }
  const startMs = nowMs();
  const { runs, stopped } = await eachUntilStopped(input.runs, (i) => {
    input.progress.step(
      `run ${i + 1} of ${input.runs}${i === 0 ? ", starting the browser" : `${SEPARATOR}${plural(input.config.steps.length, "step")} each`}`,
      i / input.runs,
    );
    return runOnce(input);
  });
  if (runs.length === 0) {
    return nothingMeasured(
      "interactions",
      input.runs,
      "run",
      nowMs() - startMs,
    );
  }
  const shiftsMeasured = input.browser === "chrome";
  const loadersSet = input.config.loaders.length > 0;
  const steps = input.config.steps.map((step, i) => {
    const each = runs.flatMap((run) => run.steps[i] ?? []);
    const moved = new Map<string, number>();
    for (const run of each) {
      for (const [where, v] of run.movers) {
        moved.set(where, (moved.get(where) ?? 0) + v / runs.length);
      }
    }
    const [top] = [...moved].sort((a, b) => b[1] - a[1]);
    const latencies = each.map((s) => s.latencyMs);
    return {
      label: step.label,
      latencyMs: median(latencies),
      latencyNoiseMs: medianAbsoluteDeviation(latencies),
      loaderMs: loadersSet ? median(each.map((s) => s.loaderMs)) : null,
      shift: shiftsMeasured ? median(each.map((s) => s.shift)) : null,
      movedMost:
        shiftsMeasured && top && top[1] >= 0.01
          ? { element: top[0], shift: top[1] }
          : null,
    };
  });
  const inps = runs.map((r) => r.inpMs);
  const inpMs = median(inps);
  const inpNoiseMs = medianAbsoluteDeviation(inps);
  const inpRating = ratingOf("inp", inpMs) ?? "good";
  const loaderBeforeFirstMs = loadersSet
    ? median(runs.map((r) => r.loaderBeforeFirstMs))
    : null;
  const elapsedMs = nowMs() - startMs;
  const headerOf = (paint: Paint, human: boolean) =>
    [
      `INP ${withNoise(inpMs, inpNoiseMs, runs.length)} ${paintRating(paint, inpRating)(human ? ratingLabel(inpRating) : inpRating)}${SEPARATOR}${plural(steps.length, "step")}`,
      paint.dim(
        contextLine([
          input.url,
          input.browser,
          throttleLabel(input.throttle),
          input.early ? "from the ready mark" : "",
          `median of ${plural(runs.length, "run")}`,
        ]),
      ),
    ].join("\n");
  return {
    exitCode: stopped ? EXIT_INTERRUPTED : 0,
    json: {
      schemaVersion: SCHEMA_VERSION,
      ok: true,
      command: "interactions",
      ...(stopped && stoppedFields(input.runs)),
      url: input.url,
      browser: input.browser,
      throttle: input.throttle,
      early: input.early,
      runs: runs.length,
      config: input.config.file ?? null,
      inpMs,
      inpNoiseMs,
      inpRating,
      loaderBeforeFirstMs,
      steps,
      elapsedMs,
      ...(!shiftsMeasured && {
        unavailable: { shift: "WebKit reports no layout-shift entries" },
      }),
    },
    text(format, paint) {
      const header = headerOf(paint, format === "human");
      // Noise is its own column, so latencies line up on their units.
      const noisy = runs.length >= 2;
      const head = ["step", "latency"];
      if (noisy) head.push("noise");
      if (loadersSet) head.push("loader");
      if (shiftsMeasured) head.push("shift");
      const rows = [headerRow(paint, head)];
      // A moved-most note goes under its step, so it can't widen the
      // step column.
      const below = new Map<number, string[]>();
      // Only a step slower than INP's good threshold is marked, since it's
      // the one to fix.
      const marks = new Map<number, (text: string) => string>();
      for (const s of steps) {
        const stepRating = ratingOf("inp", s.latencyMs);
        if (stepRating !== undefined && stepRating !== "good") {
          marks.set(rows.length, paintRating(paint, stepRating));
        }
        if (s.movedMost) {
          below.set(rows.length, [
            `${NOTE_INDENT}${paint.dim(`└ ${s.movedMost.element} moved most (${s.movedMost.shift.toFixed(3)})`)}`,
          ]);
        }
        const row = [truncateWords(s.label, LABEL_MAX), latency(s.latencyMs)];
        if (noisy) {
          row.push(
            s.latencyMs < EVENT_THRESHOLD_MS
              ? ""
              : paint.dim(`±${ms(s.latencyNoiseMs)}`),
          );
        }
        if (s.loaderMs !== null) row.push(ms(s.loaderMs));
        if (s.shift !== null) row.push(s.shift.toFixed(3));
        rows.push(row);
      }
      const moved = steps.flatMap((s) =>
        s.movedMost
          ? [
              `${s.label}: ${s.movedMost.element} moved most (${s.movedMost.shift.toFixed(3)})`,
            ]
          : [],
      );
      const notes: string[] = [];
      if (loaderBeforeFirstMs !== null && loaderBeforeFirstMs > 0) {
        notes.push(`loader before the first step: ${ms(loaderBeforeFirstMs)}`);
      }
      if (!shiftsMeasured)
        notes.push(
          paint.dim("shift: n/a, WebKit reports no layout-shift entries"),
        );
      if (format === "agent") {
        return [
          header,
          ...steps.map(
            (st) =>
              `${st.label}: latency ${withNoise(st.latencyMs, st.latencyNoiseMs, runs.length)}${st.loaderMs === null ? "" : `, loader ${ms(st.loaderMs)}`}${st.shift === null ? "" : `, shift ${st.shift.toFixed(3)}`}`,
          ),
          ...moved,
          ...notes,
          ...(stopped
            ? [stoppedLine(paint, runs.length, input.runs, "run", elapsedMs)]
            : []),
        ].join("\n");
      }
      const numeric = head.map((_, i) => i).slice(1);
      return [
        header,
        "",
        ...withNotes(withGutter(aligned(rows, numeric), marks), below),
        ...(notes.length > 0 ? ["", ...notes.map((n) => `  ${n}`)] : []),
        "",
        stopped
          ? stoppedLine(paint, runs.length, input.runs, "run", elapsedMs)
          : inpRating === "good"
            ? closingLine(
                paint,
                "Steps pass",
                `measured in ${elapsed(elapsedMs)}${SEPARATOR}${plural(input.runs, "run")}`,
              )
            : closingLine(
                paint,
                `measured in ${elapsed(elapsedMs)}`,
                `${plural(input.runs, "run")} of ${plural(steps.length, "step")}`,
              ),
      ].join("\n");
    },
  };
}
