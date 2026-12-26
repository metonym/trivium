import { TriviumError } from "./errors.ts";
import type { Format } from "./format.ts";
import type { Browser, Throttle } from "./page.ts";
import { didYouMean } from "./suggest.ts";

// The values a flag takes live here, with the parser, so a start that only
// parses, as --help and --version, loads no output or browser code.
export const FORMATS: readonly Format[] = ["human", "agent", "json"];
const THROTTLES: readonly Throttle[] = ["mobile", "desktop", "none"];

const COMMANDS = [
  "load",
  "compare",
  "interactions",
  "bundle",
  "cache",
] as const;

export type Command = (typeof COMMANDS)[number];

const BROWSERS: readonly Browser[] = ["chrome", "webkit"];
const BROWSER_COMMANDS: readonly Command[] = [
  "load",
  "compare",
  "interactions",
];
const ALL: readonly Command[] = COMMANDS;

interface FlagSpec {
  type: "boolean" | "string";
  commands: readonly Command[];
}

const FLAGS = new Map<string, FlagSpec>([
  ["help", { type: "boolean", commands: ALL }],
  ["version", { type: "boolean", commands: ALL }],
  ["json", { type: "boolean", commands: ALL }],
  ["format", { type: "string", commands: ALL }],
  ["config", { type: "string", commands: ALL }],
  ["color", { type: "boolean", commands: ALL }],
  ["no-color", { type: "boolean", commands: ALL }],
  ["runs", { type: "string", commands: BROWSER_COMMANDS }],
  ["throttle", { type: "string", commands: BROWSER_COMMANDS }],
  ["browser", { type: "string", commands: BROWSER_COMMANDS }],
  ["repeat", { type: "boolean", commands: ["load", "compare"] }],
  ["budget", { type: "string", commands: ["load"] }],
  ["immutable", { type: "boolean", commands: ["compare"] }],
  ["early", { type: "boolean", commands: ["interactions"] }],
  ["base", { type: "string", commands: ["bundle"] }],
  ["all", { type: "boolean", commands: ["bundle"] }],
]);

const SHORT = new Map([
  ["-h", "help"],
  ["-v", "version"],
]);

const FLAG_NAMES = [...FLAGS.keys()].map((name) => `--${name}`);
const WHOLE_NUMBER = /^[1-9]\d*$/;

export interface Args {
  command: Command | undefined;
  help: boolean;
  version: boolean;
  // Undefined when no flag names one, so the agent default can apply.
  format: Format | undefined;
  config: string | undefined;
  // Undefined unless a flag forces color on or off.
  color: boolean | undefined;
  positionals: string[];
  runs: number | undefined;
  throttle: Throttle | undefined;
  browser: Browser;
  repeat: boolean;
  immutable: boolean;
  early: boolean;
  base: string | undefined;
  all: boolean;
  // The raw `--budget` value, read once the config has loaded.
  budget: string | undefined;
}

const isOneOf = <T extends string>(
  options: readonly T[],
  value: string,
): value is T => options.some((option) => option === value);

// The argument after a flag, unless it's a flag too, so `--budget --help`
// is a missing value and still help.
function valueAfter(argv: readonly string[], i: number): string | undefined {
  const next = argv[i + 1];
  if (next === undefined || next.startsWith("--") || SHORT.has(next))
    return undefined;
  return next;
}

// The command named in `argv`, if any, for an error raised before the rest
// parses, so it can say which command it's about.
export function commandIn(argv: readonly string[]): Command | undefined {
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] ?? "";
    if (isOneOf(COMMANDS, arg)) return arg;
    const spec = arg.startsWith("--") ? FLAGS.get(arg.slice(2)) : undefined;
    if (spec?.type === "string" && valueAfter(argv, i) !== undefined) i++;
  }
  return undefined;
}

function usage(command: Command | undefined, message: string): TriviumError {
  const where = command === undefined ? "trivium" : `trivium ${command}`;
  return new TriviumError(
    "TV_USAGE",
    `${where}: ${message}; see ${where} --help`,
  );
}

function parseBoolean(value: string): boolean | undefined {
  if (value === "true" || value === "1") return true;
  if (value === "false" || value === "0") return false;
  return undefined;
}

// Flags in any position, as `--flag value` or `--flag=value`. `-h` and
// `--help` win over every other problem, so help is never out of reach.
export function parseArgs(argv: readonly string[]): Args {
  const command = commandIn(argv);
  const strings = new Map<string, string>();
  const booleans = new Map<string, boolean>();
  const positionals: string[] = [];
  const problems: string[] = [];
  let seenCommand = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] ?? "";
    const short = SHORT.get(arg);
    if (short !== undefined) {
      booleans.set(short, true);
      continue;
    }
    if (!arg.startsWith("-") || arg === "-") {
      if (!seenCommand && arg === command) seenCommand = true;
      else positionals.push(arg);
      continue;
    }
    const eq = arg.indexOf("=");
    const name = (eq === -1 ? arg : arg.slice(0, eq)).replace(/^--?/, "");
    const spec = arg.startsWith("--") ? FLAGS.get(name) : undefined;
    if (spec === undefined) {
      const shown = eq === -1 ? arg : arg.slice(0, eq);
      problems.push(`unknown option ${shown}${didYouMean(shown, FLAG_NAMES)}`);
      continue;
    }
    if (spec.type === "boolean") {
      const text = arg.slice(eq + 1);
      const on = eq === -1 ? true : parseBoolean(text);
      if (on !== undefined) booleans.set(name, on);
      else
        problems.push(
          `--${name} takes true or false, not ${JSON.stringify(text)}`,
        );
      continue;
    }
    const value = eq === -1 ? valueAfter(argv, i) : arg.slice(eq + 1);
    if (eq === -1 && value !== undefined) i++;
    if (value === undefined || value === "") {
      problems.push(`--${name} needs a value`);
      continue;
    }
    strings.set(name, value);
  }

  const help = booleans.get("help") === true;
  const version = booleans.get("version") === true;
  const colorOn = booleans.get("color") === true;
  const colorOff = booleans.get("no-color") === true;
  const color = colorOn ? true : colorOff ? false : undefined;
  if (help || version) return { ...EMPTY, command, help, version, color };
  if (problems.length > 0) throw usage(command, problems.join("; "));

  const first = positionals[0];
  if (command === undefined) {
    if (first !== undefined) {
      throw usage(
        undefined,
        `unknown command ${JSON.stringify(first)}${didYouMean(first, COMMANDS)}`,
      );
    }
    throw usage(undefined, `name a command: ${COMMANDS.join(", ")}`);
  }
  for (const name of [...strings.keys(), ...booleans.keys()]) {
    const spec = FLAGS.get(name);
    if (spec && !spec.commands.includes(command)) {
      problems.push(
        `--${name} doesn't apply to ${command}; it's for ${spec.commands.join(", ")}`,
      );
      // Its value is moot, so it isn't checked as well.
      strings.delete(name);
      booleans.delete(name);
    }
  }

  let format: Format | undefined;
  const formatName = strings.get("format");
  if (formatName !== undefined) {
    if (isOneOf(FORMATS, formatName)) format = formatName;
    else
      problems.push(
        `--format takes ${FORMATS.join(", ")}, not ${JSON.stringify(formatName)}${didYouMean(formatName, FORMATS)}`,
      );
  }
  const json = booleans.get("json");
  if (json === true) {
    if (format !== undefined && format !== "json") {
      problems.push(`--json and --format ${format} disagree: pass one`);
    }
    format = "json";
  }

  let runs: number | undefined;
  const runsText = strings.get("runs");
  if (runsText !== undefined) {
    if (WHOLE_NUMBER.test(runsText)) runs = Number(runsText);
    else
      problems.push(
        `--runs takes a whole number of 1 or more, not ${JSON.stringify(runsText)}`,
      );
  }
  let throttle: Throttle | undefined;
  const throttleName = strings.get("throttle");
  if (throttleName !== undefined) {
    if (isOneOf(THROTTLES, throttleName)) throttle = throttleName;
    else
      problems.push(
        `--throttle takes ${THROTTLES.join(", ")}, not ${JSON.stringify(throttleName)}${didYouMean(throttleName, THROTTLES)}`,
      );
  }
  let browser: Browser = "chrome";
  const browserName = strings.get("browser");
  if (browserName !== undefined) {
    if (isOneOf(BROWSERS, browserName)) browser = browserName;
    else
      problems.push(
        `--browser takes ${BROWSERS.join(" or ")}, not ${JSON.stringify(browserName)}${didYouMean(browserName, BROWSERS)}`,
      );
  }

  const most = command === "compare" ? 2 : 1;
  if (positionals.length > most) {
    problems.push(
      `takes at most ${most === 1 ? "one argument" : "two arguments"}, got ${positionals.map((p) => JSON.stringify(p)).join(" ")}`,
    );
  }
  if (command === "compare" && positionals.length < 2) {
    problems.push("needs two builds or URLs to compare, A then B");
  }
  if (colorOn && colorOff)
    problems.push("--color and --no-color disagree: pass one");
  if (problems.length > 0) throw usage(command, problems.join("; "));

  return {
    color,
    command,
    help,
    version,
    format,
    config: strings.get("config"),
    positionals,
    runs,
    throttle,
    browser,
    repeat: booleans.get("repeat") === true,
    immutable: booleans.get("immutable") === true,
    early: booleans.get("early") === true,
    base: strings.get("base"),
    all: booleans.get("all") === true,
    budget: strings.get("budget"),
  };
}

const EMPTY: Args = {
  command: undefined,
  help: false,
  version: false,
  format: undefined,
  config: undefined,
  color: undefined,
  positionals: [],
  runs: undefined,
  throttle: undefined,
  browser: "chrome",
  repeat: false,
  immutable: false,
  early: false,
  base: undefined,
  all: false,
  budget: undefined,
};

// The format named in `argv` even when the rest doesn't parse, so a usage
// error under `--json` is JSON too.
export function formatIn(argv: readonly string[]): Format | undefined {
  for (const [i, arg] of argv.entries()) {
    if (arg === "--json" || arg === "--json=true" || arg === "--json=1")
      return "json";
    const value =
      arg === "--format"
        ? argv[i + 1]
        : arg.startsWith("--format=")
          ? arg.slice(9)
          : undefined;
    if (value !== undefined && isOneOf(FORMATS, value)) return value;
  }
  return undefined;
}
