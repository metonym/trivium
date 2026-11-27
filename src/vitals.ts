import type { ResolvedConfig } from "./load-config.ts";
import { type Browser, type Throttle, waitFor, withPage } from "./page.ts";

type MetricKey =
  | "ttfb"
  | "fcp"
  | "lcp"
  | "cls"
  | "tbt"
  | "longestTask"
  | "ready"
  | "element"
  | "load";

export interface Metric {
  key: MetricKey;
  label: string;
  // CLS is a score; the rest are milliseconds.
  unit: "ms" | "score";
}

type Vitals = Partial<Record<MetricKey, number>>;

export interface Requests {
  network: number;
  revalidated: number;
  cache: number;
}

export interface LoadRun {
  vitals: Vitals;
  bytesByType: Record<string, number>;
  requests: Requests;
}

// Entry types WebKit doesn't report, so neither are the metrics built on
// them: checked on macOS's WebKit, whose supportedEntryTypes lack both.
const WEBKIT_LACKS = new Map<MetricKey, string>([
  ["cls", "WebKit reports no layout-shift entries"],
  ["tbt", "WebKit reports no longtask entries"],
  ["longestTask", "WebKit reports no longtask entries"],
  ["element", "WebKit can't run a script before the page's own"],
]);

const capitalize = (text: string) =>
  (text[0]?.toUpperCase() ?? "") + text.slice(1);

export function metricsFor(config: ResolvedConfig): Metric[] {
  const metrics: Metric[] = [
    { key: "ttfb", label: "TTFB", unit: "ms" },
    { key: "fcp", label: "FCP", unit: "ms" },
    { key: "lcp", label: "LCP", unit: "ms" },
    { key: "cls", label: "CLS", unit: "score" },
    { key: "tbt", label: "TBT", unit: "ms" },
    { key: "longestTask", label: "Longest task", unit: "ms" },
    {
      key: "ready",
      label:
        config.readyMark === undefined
          ? "Ready (load)"
          : capitalize(config.readyMark),
      unit: "ms",
    },
    { key: "load", label: "Load", unit: "ms" },
  ];
  if (config.element) {
    metrics.push({
      key: "element",
      label: capitalize(config.element.label),
      unit: "ms",
    });
  }
  return metrics;
}

export type Rating = "good" | "needs-improvement" | "poor";

// spec: web.dev's thresholds for TTFB, FCP, LCP, CLS and INP, and
// Lighthouse's mobile scoring for TBT, which has no field threshold:
// good up to the first, poor past the second.
const THRESHOLDS = new Map<MetricKey | "inp", readonly [number, number]>([
  ["ttfb", [800, 1800]],
  ["fcp", [1800, 3000]],
  ["lcp", [2500, 4000]],
  ["cls", [0.1, 0.25]],
  ["tbt", [200, 600]],
  ["inp", [200, 500]],
]);

// Undefined for a metric with no published threshold, such as `load`,
// so trivium never invents one.
export function ratingOf(
  key: MetricKey | "inp",
  value: number,
): Rating | undefined {
  const bounds = THRESHOLDS.get(key);
  if (bounds === undefined) return undefined;
  return value <= bounds[0]
    ? "good"
    : value <= bounds[1]
      ? "needs-improvement"
      : "poor";
}

// Why `browser` can't measure `key`, or undefined when it can.
export function unavailableReason(
  browser: Browser,
  key: MetricKey,
): string | undefined {
  return browser === "webkit" ? WEBKIT_LACKS.get(key) : undefined;
}

// The ready state in a person's words, since a timeout's message is
// read by someone who didn't write the page-side expression.
export function readyName(config: ResolvedConfig): string {
  return config.readyMark === undefined
    ? "load"
    : `its ready mark, ${JSON.stringify(config.readyMark)}`;
}

// A page without a ready mark is ready at `load`, since nothing else
// says when it's interactive.
export function readyExpression(config: ResolvedConfig): string {
  return config.readyMark === undefined
    ? `document.readyState === "complete"`
    : `performance.getEntriesByName(${JSON.stringify(config.readyMark)}).length > 0 || document.readyState === "complete"`;
}

const readyTime = (config: ResolvedConfig) =>
  config.readyMark === undefined
    ? `performance.getEntriesByType("navigation")[0]?.loadEventEnd`
    : `performance.getEntriesByName(${JSON.stringify(config.readyMark)})[0]?.startTime`;

// Raw entries only, since late ones keep arriving until the page settles.
// Each observer is its own try: an entry type a browser lacks can throw.
function observer(config: ResolvedConfig): string {
  const element = config.element
    ? `new MutationObserver((_, o) => {
        if (document.querySelector(${JSON.stringify(config.element.selector)})) { v.element = performance.now(); o.disconnect(); }
      }).observe(document, { subtree: true, childList: true });`
    : "";
  return `
  window.__vitals = { lcp: 0, shifts: [], tasks: [] };
  const v = window.__vitals;
  const watch = (type, each) => {
    try { new PerformanceObserver((l) => { for (const e of l.getEntries()) each(e); }).observe({ type, buffered: true }); } catch {}
  };
  watch("paint", (e) => { if (e.name === "first-contentful-paint") v.fcp = e.startTime; });
  watch("largest-contentful-paint", (e) => { v.lcp = e.startTime; });
  watch("layout-shift", (e) => { if (!e.hadRecentInput) v.shifts.push([e.startTime, e.value]); });
  watch("longtask", (e) => { v.tasks.push([e.startTime, e.duration]); });
  ${element}
`;
}

const summarize = (config: ResolvedConfig) => `(() => {
  const v = window.__vitals;
  const nav = performance.getEntriesByType("navigation")[0];
  // CLS is the largest session window, never the sum: shifts under 1 s
  // apart, at most 5 s long.
  let cls = 0, session = 0, first = 0, last = -Infinity;
  for (const [t, value] of v.shifts) {
    if (t - last > 1000 || t - first > 5000) { session = 0; first = t; }
    session += value; last = t; cls = Math.max(cls, session);
  }
  // TBT counts only a long task's time over 50 ms, from first paint on.
  const after = v.tasks.filter(([t]) => t >= v.fcp);
  return {
    ttfb: nav ? nav.responseStart : undefined,
    fcp: v.fcp,
    lcp: v.lcp || undefined,
    cls,
    tbt: after.reduce((sum, [, d]) => sum + Math.max(0, d - 50), 0),
    longestTask: Math.max(0, ...v.tasks.map(([, d]) => d)),
    ready: ${readyTime(config)},
    element: v.element,
    load: nav ? nav.loadEventEnd : undefined,
  };
})()`;

// WebKit's bytes and requests, from Resource Timing: same-origin only,
// since a cross-origin entry without Timing-Allow-Origin reads 0 bytes.
// A response off the network carries headers, so 0 bytes is the cache.
const RESOURCES = `(() => {
  const type = (e) => {
    if (e.entryType === "navigation") return "Document";
    const path = new URL(e.name).pathname;
    if (/\\.m?js$/.test(path)) return "Script";
    if (/\\.css$/.test(path)) return "Stylesheet";
    if (/\\.(woff2?|ttf|otf)$/.test(path)) return "Font";
    if (/\\.(png|jpe?g|gif|webp|avif|svg|ico)$/.test(path)) return "Image";
    return e.initiatorType === "fetch" || e.initiatorType === "xmlhttprequest" ? "Fetch" : "Other";
  };
  const entries = [...performance.getEntriesByType("navigation"), ...performance.getEntriesByType("resource")]
    .filter((e) => new URL(e.name).origin === location.origin);
  return entries.map((e) => ({ type: type(e), bytes: e.transferSize, status: e.responseStatus ?? 0 }));
})()`;

interface Resource {
  type: string;
  bytes: number;
  status: number;
}

const SCRIPT_URL = /\.js(\?|$)/;

interface CdpResponse {
  requestId: string;
  type: string;
  response: { url: string; status: number; fromDiskCache?: boolean };
}

interface LoadOptions {
  browser: Browser;
  throttle: Throttle;
  // A second visit with a warm cache, instead of a cold first one.
  repeat: boolean;
  // Aborted by Ctrl-C: the page closes and the load rejects with Stopped.
  signal?: AbortSignal;
}

// A fresh view per load, since a reused one keeps fonts and
// compiled code.
export function measureLoad(
  url: string,
  config: ResolvedConfig,
  options: LoadOptions,
): Promise<LoadRun> {
  return withPage(
    {
      browser: options.browser,
      throttle: options.throttle,
      initScript: observer(config),
      cache: options.repeat,
    },
    async (page) => {
      const bytesByType: Record<string, number> = {};
      const requests: Requests = { network: 0, revalidated: 0, cache: 0 };
      let measuring = !options.repeat;
      if (page.browser === "chrome") {
        const types = new Map<string, string>();
        const servedFromCache = new Set<string>();
        page.view.addEventListener<{ requestId: string }>(
          "Network.requestServedFromCache",
          (event) => servedFromCache.add(event.data.requestId),
        );
        page.view.addEventListener<CdpResponse>(
          "Network.responseReceived",
          ({ data }) => {
            if (!measuring || data.response.url.startsWith("data:")) return;
            // A `<link rel="prefetch">` is typed "Other", so a script URL
            // names it.
            const prefetched =
              data.type === "Other" && SCRIPT_URL.test(data.response.url);
            types.set(
              data.requestId,
              prefetched ? "Script (prefetched)" : data.type,
            );
            if (
              servedFromCache.has(data.requestId) ||
              data.response.fromDiskCache === true
            ) {
              requests.cache++;
            } else if (data.response.status === 304) requests.revalidated++;
            else requests.network++;
          },
        );
        page.view.addEventListener<{
          requestId: string;
          encodedDataLength: number;
        }>("Network.loadingFinished", ({ data }) => {
          const type = types.get(data.requestId);
          if (type !== undefined) {
            bytesByType[type] =
              (bytesByType[type] ?? 0) + data.encodedDataLength;
          }
        });
      }
      if (options.repeat) {
        await page.navigate(url);
        await waitFor(page.view, `document.readyState === "complete"`, "load");
        // Idle-time prefetches fill the cache too.
        await page.settle();
        measuring = true;
      }
      await page.navigate(url);
      await waitFor(
        page.view,
        "window.__vitals?.fcp !== undefined",
        "a first paint",
      );
      // Late work, such as hydration and idle-time imports, finishes first.
      await page.settle();
      const vitals = await page.view.evaluate<Vitals>(summarize(config));
      if (page.browser === "webkit") {
        for (const r of await page.view.evaluate<Resource[]>(RESOURCES)) {
          if (r.status === 304) requests.revalidated++;
          else if (r.bytes === 0) requests.cache++;
          else requests.network++;
          bytesByType[r.type] = (bytesByType[r.type] ?? 0) + r.bytes;
        }
        for (const key of WEBKIT_LACKS.keys()) delete vitals[key];
      }
      return { vitals, bytesByType, requests };
    },
    options.signal,
  );
}
