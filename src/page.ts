import { nowMs } from "./env.ts";
import { TriviumError } from "./errors.ts";
import { reapViewProfiles } from "./reaper.ts";

/** A browser trivium drives through `Bun.WebView`. */
export type Browser = "chrome" | "webkit";

// spec: Lighthouse's presets as it applies them with
// --throttling-method=devtools, so the numbers match that run's: its
// simulated round trip times 3.75 as per-request latency, its
// throughput times 0.9, in kbit/s of 1,024 bits. Lighthouse applies no
// network throttling on desktop, which would make it `none`, so desktop
// is its Dense 4G (40 ms, 10,240 kbit/s) through the same factors.
const RTT_FACTOR = 3.75;
const THROUGHPUT_FACTOR = 0.9;
export type Throttle = "mobile" | "desktop" | "none";

interface Preset {
  latencyMs: number;
  downKbps: number;
  upKbps: number;
  cpuSlowdown: number;
}

const THROTTLE: Record<Throttle, Preset | undefined> = {
  mobile: {
    latencyMs: 150 * RTT_FACTOR,
    downKbps: 1.6 * 1024 * THROUGHPUT_FACTOR,
    upKbps: 750 * THROUGHPUT_FACTOR,
    cpuSlowdown: 4,
  },
  desktop: {
    latencyMs: 40 * RTT_FACTOR,
    downKbps: 10 * 1024 * THROUGHPUT_FACTOR,
    upKbps: 10 * 1024 * THROUGHPUT_FACTOR,
    cpuSlowdown: 1,
  },
  none: undefined,
};

// CDP takes bytes per second, so kbit/s convert as Lighthouse converts
// them, rounding down.
const toBytesPerSecond = (kbps: number) => Math.floor((kbps * 1024) / 8);

interface PageOptions {
  browser: Browser;
  throttle: Throttle;
  // Runs before the page's own scripts on Chrome; on WebKit, which can't
  // inject one, right after each navigation, so its observers read
  // buffered entries.
  initScript?: string;
  // Keep the HTTP cache on, to measure a repeat visit.
  cache?: boolean;
}

interface Page {
  readonly view: Bun.WebView;
  readonly browser: Browser;
  navigate(url: string): Promise<void>;
  settle(options?: { quietMs?: number; timeoutMs?: number }): Promise<void>;
  close(): void;
}

const VIEWPORT = { width: 1400, height: 900 };

// The page-side poll `waitFor` runs: one round trip, resolving within a
// frame of the condition instead of at the next poll from Bun.
const poll = (
  expression: string,
  timeoutMs: number,
) => `new Promise((resolve) => {
  const end = performance.now() + ${timeoutMs};
  (function check() {
    let value;
    try { value = (${expression}); } catch {}
    if (value) resolve(true);
    else if (performance.now() > end) resolve(false);
    else setTimeout(check, 16);
  })();
})`;

// `what` names the state in the error, in a person's words, since the
// page-side expression means nothing to someone who didn't write it.
export async function waitFor(
  view: Bun.WebView,
  expression: string,
  what: string,
  timeoutMs = 30_000,
): Promise<void> {
  const met = await view.evaluate<boolean>(poll(expression, timeoutMs));
  if (!met) {
    throw new TriviumError(
      "TV_TIMEOUT",
      `trivium: the page didn't reach ${what} within ${timeoutMs / 1000} s: check the URL, and readyMark in the config`,
    );
  }
}

const IDLE = `new Promise((resolve) => (window.requestIdleCallback ?? setTimeout)(() => resolve(), { timeout: 1000 }))`;

// WebKit has no CDP to report requests in flight, so it settles on what
// the page reports: no new resource entry for `quiet` ms, then an idle
// callback, and again if one arrived during it.
const settleInPage = (
  quietMs: number,
  timeoutMs: number,
) => `new Promise((resolve) => {
  const end = performance.now() + ${timeoutMs};
  const count = () => performance.getEntriesByType("resource").length;
  let seen = count(), since = performance.now();
  (function check() {
    if (count() !== seen) { seen = count(); since = performance.now(); }
    if (performance.now() > end) return resolve(false);
    if (performance.now() - since < ${quietMs}) return setTimeout(check, 25);
    const before = seen;
    (window.requestIdleCallback ?? setTimeout)(() => {
      if (count() === before) resolve(true);
      else { seen = count(); since = performance.now(); setTimeout(check, 25); }
    }, { timeout: 1000 });
  })();
})`;

async function nextFrame(view: Bun.WebView): Promise<void> {
  await view.evaluate(
    "new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, 0)))",
  );
}

function openFailed(browser: Browser, error: unknown): TriviumError {
  const message = error instanceof Error ? error.message : String(error);
  const fix =
    browser === "chrome"
      ? "install Chrome, or set BUN_CHROME_PATH to its binary"
      : "WebKit runs on macOS only: pass --browser chrome";
  return new TriviumError(
    "TV_UNSUPPORTED",
    `trivium: ${browser} didn't start: ${message}: ${fix}`,
    { cause: error },
  );
}

async function openChrome(options: PageOptions): Promise<Page> {
  let view: Bun.WebView;
  try {
    // `url: false`: never attach to the person's own Chrome.
    view = new Bun.WebView({
      ...VIEWPORT,
      backend: { type: "chrome", url: false },
    });
    // cdp() has no session until a first navigation.
    await view.navigate("about:blank");
  } catch (error) {
    throw openFailed("chrome", error);
  }
  // Bun starts Chrome at the first navigation, on a profile it
  // never removes.
  reapViewProfiles();
  const pending = new Set<string>();
  let changedMs = nowMs();
  const track = (requestId: string, inFlight: boolean) => {
    if (inFlight) pending.add(requestId);
    else pending.delete(requestId);
    changedMs = nowMs();
  };
  view.addEventListener<{ requestId: string }>(
    "Network.requestWillBeSent",
    (event) => track(event.data.requestId, true),
  );
  for (const done of [
    "Network.loadingFinished",
    "Network.loadingFailed",
  ] as const) {
    view.addEventListener<{ requestId: string }>(done, (event) =>
      track(event.data.requestId, false),
    );
  }
  await view.cdp("Network.enable");
  // Chrome is one process for every view, and so is its HTTP cache: a
  // cold load turns it off rather than trusting a fresh view.
  await view.cdp("Network.setCacheDisabled", {
    cacheDisabled: options.cache !== true,
  });
  const preset = THROTTLE[options.throttle];
  if (preset) {
    await view.cdp("Network.emulateNetworkConditions", {
      offline: false,
      latency: preset.latencyMs,
      downloadThroughput: toBytesPerSecond(preset.downKbps),
      uploadThroughput: toBytesPerSecond(preset.upKbps),
    });
    await view.cdp("Emulation.setCPUThrottlingRate", {
      rate: preset.cpuSlowdown,
    });
  }
  if (options.initScript !== undefined) {
    await view.cdp("Page.addScriptToEvaluateOnNewDocument", {
      source: options.initScript,
    });
  }
  // No request in flight for `quietMs`, then an idle callback, and again
  // if that callback started a request (an idle-time prefetch). A page
  // that polls or streams never settles, so it gives up at `timeoutMs`.
  const settle = async ({ quietMs = 500, timeoutMs = 15_000 } = {}) => {
    const endMs = nowMs() + timeoutMs;
    while (nowMs() < endMs) {
      if (pending.size === 0 && nowMs() - changedMs >= quietMs) {
        const idleFromMs = nowMs();
        await view.evaluate(IDLE);
        if (pending.size === 0 && changedMs < idleFromMs) return;
      }
      await Bun.sleep(25);
    }
  };
  return {
    view,
    browser: "chrome",
    navigate: (url) => view.navigate(url),
    settle,
    close: () => view.close(),
  };
}

function openWebKit(options: PageOptions): Page {
  let view: Bun.WebView;
  try {
    view = new Bun.WebView({ ...VIEWPORT, backend: "webkit" });
  } catch (error) {
    throw openFailed("webkit", error);
  }
  // Each WebKit view has its own HTTP cache, so a fresh view is a cold
  // one, and a second visit in the same view is warm.
  const navigate = async (url: string) => {
    await view.navigate(url);
    await view.evaluate(
      "performance.setResourceTimingBufferSize?.(100000) ?? true",
    );
    if (options.initScript !== undefined) {
      await view.evaluate(`(() => { ${options.initScript} })()`);
    }
  };
  const settle = async ({ quietMs = 500, timeoutMs = 15_000 } = {}) => {
    await view.evaluate(settleInPage(quietMs, timeoutMs));
  };
  return {
    view,
    browser: "webkit",
    navigate,
    settle,
    close: () => view.close(),
  };
}

// Never a reused view, since one keeps fonts and compiled code.
function openPage(options: PageOptions): Promise<Page> {
  return options.browser === "chrome"
    ? openChrome(options)
    : Promise.try(() => openWebKit(options));
}

// Thrown into a run that Ctrl-C or SIGTERM stopped, so the loop that ran
// it ends with what finished.
class Stopped extends Error {
  constructor() {
    super("stopped");
    this.name = "Stopped";
  }
}

// A load takes seconds, so a stop closes its page at once rather than
// waiting for it: the run rejects with Stopped, and whatever the closed
// page throws after that is dropped. A page still opening when the stop
// came is closed as soon as it opens.
export function withPage<T>(
  options: PageOptions,
  use: (page: Page) => Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  if (signal?.aborted === true) return Promise.reject(new Stopped());
  const opened = openPage(options);
  let closed = false;
  const close = (page: Page) => {
    if (closed) return;
    closed = true;
    page.close();
  };
  const work = opened.then(async (page) => {
    try {
      return await use(page);
    } finally {
      close(page);
    }
  });
  if (signal === undefined) return work;
  return new Promise<T>((resolve, reject) => {
    const stop = () => {
      reject(new Stopped());
      opened.then(close, () => {});
    };
    signal.addEventListener("abort", stop, { once: true });
    work
      .finally(() => signal.removeEventListener("abort", stop))
      .then(resolve, reject);
  });
}

// A person doesn't wait for the network between steps, so only a short
// settle follows the frame: enough for what the step itself loaded.
export async function afterInteraction(page: Page): Promise<void> {
  await nextFrame(page.view);
  await page.settle({ quietMs: 150 });
}

// Twice the 2 frames measured, because Chrome reports an event's timing
// only once the frame it caused is on screen, after the page settles.
const REPORT_FRAMES = 4;

export async function eventTimingsReported(page: Page): Promise<void> {
  for (let i = 0; i < REPORT_FRAMES; i++) await nextFrame(page.view);
}

// A stop ends the loop with the runs that finished, so a partial result
// can still be reported; any other failure is the run's.
export async function eachUntilStopped<T>(
  count: number,
  measure: (index: number, done: readonly T[]) => Promise<T>,
): Promise<{ runs: T[]; stopped: boolean }> {
  const runs: T[] = [];
  for (let i = 0; i < count; i++) {
    try {
      runs.push(await measure(i, runs));
    } catch (error) {
      if (error instanceof Stopped) return { runs, stopped: true };
      throw error;
    }
  }
  return { runs, stopped: false };
}
