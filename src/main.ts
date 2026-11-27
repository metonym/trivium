import { version } from "../package.json";
import { agentVariable, defaultFormat } from "./agent.ts";
import { type Args, commandIn, formatIn, parseArgs } from "./args.ts";
import { runBundle } from "./bundle.ts";
import { runCache } from "./cache.ts";
import { runCompare } from "./compare.ts";
import { nowMs, processEnv, workingDirectory } from "./env.ts";
import { toTriviumError, TriviumError } from "./errors.ts";
import {
  createPaint,
  type Format,
  FORMATS,
  type Outcome,
  type Paint,
  PLAIN,
  SCHEMA_VERSION,
} from "./format.ts";
import { helpText } from "./help.ts";
import { runInteractions } from "./interactions.ts";
import { loadConfig, type ResolvedConfig } from "./load-config.ts";
import { runLoad } from "./load.ts";
import type { Throttle } from "./page.ts";
import { createProgress, type Progress, SILENT } from "./progress.ts";

interface Io {
  stdout(text: string): void;
  stderr(text: string): void;
  // Whether stdout and stderr are terminals, the default for color.
  isTerminal?: boolean;
  stderrIsTerminal?: boolean;
  // Writes to stderr without a newline, for the progress line.
  progressWrite?: (text: string) => void;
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

async function run(
  args: Args,
  cwd: string,
  progress: Progress,
): Promise<Outcome> {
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
    case "load":
      return runLoad({
        url: urlOf(args, config),
        config,
        browser,
        throttle,
        runs: args.runs ?? DEFAULT_RUNS.load,
        repeat: args.repeat,
        progress,
      });
    case "compare":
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
      });
    case "interactions":
      return runInteractions({
        url: urlOf(args, config),
        config,
        browser,
        throttle,
        runs: args.runs ?? DEFAULT_RUNS.interactions,
        early: args.early,
        progress,
      });
    case "bundle":
      return runBundle({
        dir: args.positionals[0] ?? "dist",
        base: args.base,
        all: args.all,
        cwd,
        config,
      });
    case "cache":
      return runCache({ url: urlOf(args, config), config });
    case undefined:
      throw new TriviumError(
        "TV_USAGE",
        "trivium: name a command; see trivium --help",
      );
  }
}

// Color on a terminal unless NO_COLOR (no-color.org) or a coding agent
// says otherwise; --color and --no-color win over both.
function wantsColor(
  forced: boolean | undefined,
  terminal: boolean | undefined,
  env: Readonly<Record<string, string | undefined>>,
): boolean {
  return (
    forced ??
    (terminal === true &&
      (env.NO_COLOR ?? "") === "" &&
      agentVariable(env) === undefined)
  );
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

function printError(
  error: TriviumError,
  format: Format | undefined,
  io: Io,
  paint: Paint,
): void {
  if (format === "json") {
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
  },
  env: Readonly<Record<string, string | undefined>> = processEnv(),
  cwd: string = workingDirectory(),
): Promise<0 | 1 | 2> {
  const errorPaint = wantsColor(forcedIn(argv), io.stderrIsTerminal, env)
    ? createPaint()
    : PLAIN;
  let args: Args;
  try {
    args = parseArgs(argv);
  } catch (error) {
    printError(toTriviumError(error), formatIn(argv), io, errorPaint);
    return 2;
  }
  const outPaint = wantsColor(args.color, io.isTerminal, env)
    ? createPaint()
    : PLAIN;
  if (args.help) {
    io.stdout(helpText(commandIn(argv), outPaint));
    return 0;
  }
  if (args.version) {
    io.stdout(version);
    return 0;
  }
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
    io.stderrIsTerminal === true &&
    format === "human" &&
    agentVariable(env) === undefined
      ? createProgress(io.progressWrite, errorPaint, nowMs)
      : SILENT;
  try {
    const outcome = await run(args, cwd, progress).finally(() =>
      progress.clear(),
    );
    // Color is for the human format only: the agent format and JSON are
    // read by programs.
    io.stdout(
      format === "json"
        ? JSON.stringify(outcome.json)
        : outcome.text(format, format === "human" ? outPaint : PLAIN),
    );
    return outcome.exitCode;
  } catch (error) {
    printError(toTriviumError(error), format, io, errorPaint);
    return 2;
  }
}
