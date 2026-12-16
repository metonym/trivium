import { version } from "../package.json";
import { type Args, commandIn, formatIn, FORMATS, parseArgs } from "./args.ts";
import { nowMs, processEnv, workingDirectory } from "./env.ts";
import { toTriviumError, TriviumError } from "./errors.ts";
import type { Format, Outcome } from "./format.ts";
import type {
  createStatusLine as createLine,
  LiveOptions,
  SignalTarget,
} from "./live.ts";
import type { ResolvedConfig } from "./load-config.ts";
import type { Throttle } from "./page.ts";
import type { Paint, Progress } from "./terminal.ts";

// Only the parser loads before the arguments are read: the version needs
// nothing else, the help and a usage error the terminal module, and each
// command its own modules, imported when it runs.

interface Io {
  stdout(text: string): void;
  stderr(text: string): void;
  // Whether stdout and stderr are terminals, the default for color.
  isTerminal?: boolean;
  stderrIsTerminal?: boolean;
  // Writes to stderr without a newline, for the progress line.
  progressWrite?: (text: string) => void;
  // The terminals' widths now, so no line is wider.
  stdoutColumns?: () => number | undefined;
  stderrColumns?: () => number | undefined;
  // Where Ctrl-C and SIGTERM arrive; without it, nothing handles them.
  signals?: SignalTarget;
}

const DEFAULT_RUNS = { load: 5, compare: 7, interactions: 3 } as const;

function urlOf(args: Args, config: ResolvedConfig): string {
  const url = args.positionals[0] ?? config.url;
  if (url === undefined) {
    throw new TriviumError(
      "TV_USAGE",
      `trivium ${args.command ?? ""}: no URL: pass one, or set url in ${config.file ?? "trivium.config.ts"}`,
    );
  }
  return url;
}

// Throttling needs CDP, which only Chrome has: on WebKit the default is
// none, and asking for a preset is an error, before any work.
const throttleOf = (args: Args): Throttle =>
  args.throttle ?? (args.browser === "chrome" ? "mobile" : "none");

// Only the commands that drive a browser handle Ctrl-C, since they run
// for seconds or minutes and the runs that finished are worth printing.
const MEASURING = new Set(["load", "compare", "interactions"]);

async function run(
  args: Args,
  cwd: string,
  progress: Progress,
  signal?: AbortSignal,
): Promise<Outcome> {
  const stoppable = signal === undefined ? {} : { signal };
  const { loadConfig } = await import("./load-config.ts");
  const config = await loadConfig(args.config, cwd);
  const browser = args.browser;
  const throttle = throttleOf(args);
  if (browser === "webkit" && throttle !== "none") {
    throw new TriviumError(
      "TV_UNSUPPORTED",
      `trivium ${args.command ?? ""}: --throttle ${throttle} needs Chrome: WebKit has no CDP to throttle with; pass --browser chrome, or --throttle none`,
    );
  }
  switch (args.command) {
    case "load": {
      const { runLoad } = await import("./load.ts");
      const { parseBudgetFlag } = await import("./budget.ts");
      // The flag's limits beat the config's key by key, so a one-off run
      // can tighten one limit without restating the rest.
      const budget = new Map([
        ...config.budget,
        ...(args.budget === undefined ? [] : parseBudgetFlag(args.budget)),
      ]);
      return runLoad({
        budget,
        url: urlOf(args, config),
        config,
        browser,
        throttle,
        runs: args.runs ?? DEFAULT_RUNS.load,
        repeat: args.repeat,
        progress,
        ...stoppable,
      });
    }
    case "compare": {
      const { runCompare } = await import("./compare.ts");
      return runCompare({
        targets: [args.positionals[0] ?? "", args.positionals[1] ?? ""],
        cwd,
        config,
        browser,
        throttle,
        runs: args.runs ?? DEFAULT_RUNS.compare,
        repeat: args.repeat,
        immutable: args.immutable,
        progress,
        ...stoppable,
      });
    }
    case "interactions": {
      const { runInteractions } = await import("./interactions.ts");
      return runInteractions({
        url: urlOf(args, config),
        config,
        browser,
        throttle,
        runs: args.runs ?? DEFAULT_RUNS.interactions,
        early: args.early,
        progress,
        ...stoppable,
      });
    }
    case "bundle": {
      const { runBundle } = await import("./bundle.ts");
      return runBundle({
        dir: args.positionals[0] ?? "dist",
        base: args.base,
        all: args.all,
        cwd,
        config,
      });
    }
    case "cache": {
      const { runCache } = await import("./cache.ts");
      return runCache({ url: urlOf(args, config), config });
    }
    case undefined:
      throw new TriviumError(
        "TV_USAGE",
        "trivium: name a command; see trivium --help",
      );
  }
}

// The forced color from argv even when the rest doesn't parse, so a usage
// error honors --no-color.
const forcedIn = (argv: readonly string[]): boolean | undefined =>
  argv.includes("--no-color")
    ? false
    : argv.includes("--color")
      ? true
      : undefined;

// The prefix that names the command in red, and the pointer to --help in
// gray, so the problem stands out from the advice.
const ERROR_PREFIX = /^(trivium[^:]*:)/;
const ERROR_POINTER = /(; see trivium[^;]*--help)$/;
const paintError = (message: string, paint: Paint) =>
  message
    .replace(ERROR_PREFIX, (prefix) => paint.bad(prefix))
    .replace(ERROR_POINTER, (pointer) => paint.dim(pointer));

async function printError(
  error: TriviumError,
  format: Format | undefined,
  io: Io,
  paint: Paint,
): Promise<void> {
  if (format === "json") {
    const { SCHEMA_VERSION } = await import("./format.ts");
    io.stdout(
      JSON.stringify({
        schemaVersion: SCHEMA_VERSION,
        ok: false,
        error: { kind: error.kind, code: error.code, message: error.message },
      }),
    );
  } else
    io.stderr(
      format === "agent" ? error.message : paintError(error.message, paint),
    );
}

// Takes the arguments after the binary; `io`, `env` and `cwd` are
// parameters so a test runs it in-process.
export async function main(
  argv: readonly string[],
  io: Io = {
    stdout: (text) => process.stdout.write(`${text}\n`),
    stderr: (text) => process.stderr.write(`${text}\n`),
    isTerminal: process.stdout.isTTY === true,
    stderrIsTerminal: process.stderr.isTTY === true,
    progressWrite: (text) => void process.stderr.write(text),
    stdoutColumns: () => process.stdout.columns,
    stderrColumns: () => process.stderr.columns,
    signals: process,
  },
  env: Readonly<Record<string, string | undefined>> = processEnv(),
  cwd: string = workingDirectory(),
): Promise<0 | 1 | 2 | 130> {
  let args: Args | undefined;
  let parseError: unknown;
  try {
    args = parseArgs(argv);
  } catch (error) {
    parseError = error;
  }
  // The help wins when both are asked for.
  if (args?.version === true && !args.help) {
    io.stdout(version);
    return 0;
  }
  const { createPaint, fitTerminal, isAgent, PLAIN, SILENT, wantsColor } =
    await import("./terminal.ts");
  const errorPaint = wantsColor(
    forcedIn(argv),
    io.stderrIsTerminal === true,
    env,
    isAgent(env),
  )
    ? createPaint()
    : PLAIN;
  if (args === undefined) {
    await printError(
      toTriviumError(parseError),
      formatIn(argv),
      io,
      errorPaint,
    );
    return 2;
  }
  const outPaint = wantsColor(
    args.color,
    io.isTerminal === true,
    env,
    isAgent(env),
  )
    ? createPaint()
    : PLAIN;
  if (args.help) {
    const { helpText } = await import("./help.ts");
    io.stdout(
      fitTerminal(
        helpText(commandIn(argv), outPaint),
        io.isTerminal === true,
        io.stdoutColumns?.(),
      ),
    );
    return 0;
  }
  const [{ defaultFormat }, live] = await Promise.all([
    import("./agent.ts"),
    import("./live.ts"),
  ]);
  let format = args.format;
  if (format === undefined) {
    const chosen = defaultFormat(env, FORMATS);
    if ("error" in chosen) {
      io.stderr(chosen.error);
      return 2;
    }
    format = chosen.format;
    if (chosen.notice !== undefined) io.stderr(chosen.notice);
  }
  // The progress line goes where a person watches: stderr on a
  // terminal, never for a coding agent or a format a program reads.
  const progress =
    io.progressWrite !== undefined &&
    format === "human" &&
    live.wantsRedraw(io.stderrIsTerminal === true, env, isAgent(env))
      ? statusProgress(live.createStatusLine, {
          write: io.progressWrite,
          redraw: true,
          paint: errorPaint,
          glyphs: live.wantsAscii(env)
            ? live.ASCII_GLYPHS
            : live.UNICODE_GLYPHS,
          nowMs,
          ...(io.stderrColumns !== undefined && { columns: io.stderrColumns }),
        })
      : SILENT;
  // The first Ctrl-C stops the load in flight and closes its page, so the
  // runs that finished print as the result, marked stopped, and it exits
  // 130 once they have. A second exits at once.
  const printed = Promise.withResolvers<void>();
  const interrupt =
    io.signals !== undefined && MEASURING.has(args.command ?? "")
      ? live.handleInterrupt({
          process: io.signals,
          write: io.progressWrite ?? (() => {}),
          terminal: io.stderrIsTerminal === true,
          onStop: () => printed.promise,
        })
      : undefined;
  try {
    const outcome = await run(args, cwd, progress, interrupt?.signal).finally(
      () => progress.clear(),
    );
    // Color is for the human format only: the agent format and JSON are
    // read by programs. On a terminal, a line wider than it, such as a
    // long URL's context line, wraps at a word rather than mid-word.
    io.stdout(
      format === "json"
        ? JSON.stringify(outcome.json)
        : format === "human"
          ? fitTerminal(
              outcome.text(format, outPaint),
              io.isTerminal === true,
              io.stdoutColumns?.(),
            )
          : outcome.text(format, PLAIN),
    );
    return outcome.exitCode;
  } catch (error) {
    await printError(toTriviumError(error), format, io, errorPaint);
    return 2;
  } finally {
    printed.resolve();
    interrupt?.dispose();
  }
}

const BAR_WIDTH = 20;

// whitney's status line, so the progress line keeps the time every live
// line here keeps: it appears after 300 ms, redraws at most 10 times a
// second in one frame, fits the terminal's width, and hides the cursor
// while it shows. The bar in it is trivium's (style/README.md).
function statusProgress(
  createStatusLine: typeof createLine,
  options: LiveOptions,
): Progress {
  const { paint } = options;
  const status = createStatusLine("", options);
  return {
    step(text, doneRatio) {
      const done = Math.round(Math.min(1, Math.max(0, doneRatio)) * BAR_WIDTH);
      // Done and to-do differ in shape as well as color, so the bar
      // reads without color too.
      const bar =
        paint.good("━".repeat(done)) + paint.dim("─".repeat(BAR_WIDTH - done));
      status.update(`${bar}  ${text}`);
    },
    clear: () => status.clear(),
  };
}
