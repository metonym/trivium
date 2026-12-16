import { version } from "../package.json";
import type { Command } from "./args.ts";
import { type Paint, SEPARATOR } from "./terminal.ts";

// One status line, Usage, Commands, Options, Examples, then the agent
// section (cli.md, Help text), within 80 columns. Section heads are bold
// and defaults gray, so a reader scans for the flag, not the fine print.

// A flag's default goes in gray after the separator, so the eye finds
// the flag first.
const flag = (p: Paint, name: string, does: string, preset?: string) =>
  `  ${name.padEnd(21)}${does}${preset === undefined ? "" : p.dim(`${SEPARATOR}${preset}`)}`;

// Examples carry their intent as a comment, as the README's do, so a
// reader picks one by what it's for.
const example = (p: Paint, intent: string, command: string) =>
  `  ${p.dim(`# ${intent}`)}\n  ${command}`;

const COMMON = (p: Paint) =>
  `  ${p.dim("and --config, --format, --json, --color, as for every command")}`;

const BROWSER_FLAGS = (p: Paint, runs: string) =>
  [
    flag(p, "--browser <name>", "chrome or webkit", "default chrome"),
    flag(p, "--throttle <preset>", "mobile, desktop or none", "default mobile"),
    flag(
      p,
      "--runs <n>",
      "runs to take the median of",
      runs === "per command" ? "default per command" : `default ${runs}`,
    ),
  ].join("\n");

function top(p: Paint): string {
  return `${p.bold("trivium")} ${version}${p.dim(`${SEPARATOR}a page's load, interactions and UX, in a real browser`)}

${p.bold("Usage")}
  trivium <command> [target] [options]

${p.bold("Commands")}
  load [url]           cold-load vitals and bytes, median of --runs
  compare <a> <b>      two builds or URLs, alternating, with a noise column
  interactions [url]   latency, loader time and layout shift per config step
  bundle [dir]         raw, gzip and brotli per file, initial against lazy
  cache [url]          Cache-Control of the page and every asset it loads

${p.bold("Options")}
${BROWSER_FLAGS(p, "per command")}
${flag(p, "--config <path>", "the config file", "trivium.config.ts, found walking up")}
${flag(p, "--format <name>", "human, agent or json", "agent for a coding agent")}
${flag(p, "--json", "same as --format json")}
${flag(p, "--color, --no-color", "force color on or off", "on in a terminal")}
${flag(p, "-h, --help", "help; <command> --help for a command's")}
${flag(p, "-v, --version", "the version")}

${p.bold("Examples")}
${example(p, "cold-load vitals, median of 5", "trivium load https://example.com")}
${example(p, "two builds, alternating, with a noise column", "trivium compare dist-main dist --repeat")}
${example(p, "fail CI when hashed assets aren't immutable", "trivium cache https://example.com")}

${p.bold("For agents")}
  Run with --json; read ok and summary. Exit 0 done, 1 problems found,
  2 called wrong. Each command's fields and every error code are in
  docs/agents.md.`;
}

const COMMAND_HELP: Record<Command, (p: Paint) => string> = {
  load: (
    p,
  ) => `${p.bold("trivium load")}${p.dim(`${SEPARATOR}cold-load vitals and bytes, median of --runs`)}

${p.bold("Usage")}
  trivium load [url] [options]

  TTFB, FCP, LCP, CLS, TBT, the longest task, the config's readyMark and
  element, bytes by type, and how each request was answered. A fresh view
  per run, with the HTTP cache off. The URL defaults to the config's url.

${p.bold("Options")}
${flag(p, "--repeat", "a second visit, with a warm cache")}
${flag(p, "--budget <limits>", "exit 1 over a limit, as lcp=2.5s,js=60kB")}
${BROWSER_FLAGS(p, "5")}
${COMMON(p)}

${p.bold("Examples")}
${example(p, "a deployed page on a phone profile", "trivium load https://example.com")}
${example(p, "a returning visitor on desktop", "trivium load --repeat --throttle desktop")}
${example(p, "a CI job holding the page to a budget", "trivium load --budget lcp=2.5s,tbt=200ms,js=60kB")}`,

  compare: (
    p,
  ) => `${p.bold("trivium compare")}${p.dim(`${SEPARATOR}two builds or URLs, with a noise column`)}

${p.bold("Usage")}
  trivium compare <a> <b> [options]

  Each side is a build directory, served on a fresh port, or a URL.
  Loads alternate, A B then B A, after one unrecorded load each.
  ~ marks a difference within twice the run-to-run noise, under 2%,
  or too small to show.

${p.bold("Options")}
${flag(p, "--repeat", "compare second visits, with a warm cache")}
${flag(p, "--immutable", "serve B's hashed assets immutable for a year")}
${BROWSER_FLAGS(p, "7")}
${COMMON(p)}

${p.bold("Examples")}
${example(p, "a branch's build against main's", "trivium compare dist-main dist")}
${example(p, "what immutable asset headers save on a repeat visit", "trivium compare dist dist --repeat --immutable")}`,

  interactions: (
    p,
  ) => `${p.bold("trivium interactions")}${p.dim(`${SEPARATOR}latency, loader time and shift per step`)}

${p.bold("Usage")}
  trivium interactions [url] [options]

  Runs the config's steps in order with native input, and reports each
  one's Event Timing latency, the basis of INP; how long a config loader
  stayed visible; and the layout it shifted, input-driven shifts too.

${p.bold("Options")}
${flag(p, "--early", "start at the ready mark, not once the page settles")}
${BROWSER_FLAGS(p, "3")}
${COMMON(p)}

${p.bold("Examples")}
${example(p, "the config's steps on a phone profile", "trivium interactions https://example.com")}
${example(p, "clicking before idle-time work is done", "trivium interactions --early --runs 5")}`,

  bundle: (
    p,
  ) => `${p.bold("trivium bundle")}${p.dim(`${SEPARATOR}raw, gzip and brotli per file`)}

${p.bold("Usage")}
  trivium bundle [dir] [options]

  Every file in the build, by default dist, as initial (index.html and
  what it links) or lazy, and what index.html carries inline. The 20
  largest are listed. No browser.

${p.bold("Options")}
${flag(p, "--base <dir>", "a build to diff against; hashes are ignored")}
${flag(p, "--all", "list every file, not only the 20 largest")}
${COMMON(p)}

${p.bold("Examples")}
${example(p, "what the first load costs", "trivium bundle dist")}
${example(p, "a branch's build against main's, for a review", "trivium bundle dist --base dist-main --json")}`,

  cache: (
    p,
  ) => `${p.bold("trivium cache")}${p.dim(`${SEPARATOR}Cache-Control of a page and every asset it loads`)}

${p.bold("Usage")}
  trivium cache [url] [options]

  Crawls the page and the same-origin assets it references, then those
  files' references. A hashed asset fails without a year-long max-age,
  and warns without immutable; the HTML fails if it's cached an hour or
  more. Exits 1 on a failure. No browser.

${p.bold("Options")}
${COMMON(p)}

${p.bold("Examples")}
${example(p, "check a deploy", "trivium cache https://example.com")}
${example(p, "gate CI on it", "trivium cache https://example.com --json")}`,
};

export function helpText(command: Command | undefined, paint: Paint): string {
  return command === undefined ? top(paint) : COMMAND_HELP[command](paint);
}
