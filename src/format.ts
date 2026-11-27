// The text shared by every command's human and agent output, beyond
// terminal.ts: trivium's units and ratings.

import { EXIT_INTERRUPTED } from "./live.ts";
import {
  failLine,
  MISSING,
  type Paint,
  plural,
  SEPARATOR,
} from "./terminal.ts";

export type Format = "human" | "agent" | "json";

export const FORMATS: readonly Format[] = ["human", "agent", "json"];

export const SCHEMA_VERSION = 1;

// A command returns all three forms, so main.ts picks one without the
// command knowing which.
export interface Outcome {
  // 130 when Ctrl-C or SIGTERM stopped the run, and it reports the
  // runs that finished.
  exitCode: 0 | 1 | typeof EXIT_INTERRUPTED;
  json: {
    schemaVersion: number;
    ok: boolean;
    command: string;
    [field: string]: unknown;
  };
  text(format: "human" | "agent", paint: Paint): string;
}

const asIs = (text: string) => text;

// Every metric and size trivium reports is better lower, so a decrease
// is good and an increase bad.
export function paintChange(
  paint: Paint,
  delta: number,
): (text: string) => string {
  return delta < 0 ? paint.good : delta > 0 ? paint.bad : asIs;
}

// The human format's word for a rating: "needs work" for
// needs-improvement, so three verdicts fit one 80-column line. JSON
// keeps the full name.
export function ratingLabel(rating: string | undefined): string {
  return rating === "needs-improvement" ? "needs work" : (rating ?? "");
}

// A rating's color, so good, needs-improvement and poor read at a glance.
export function paintRating(
  paint: Paint,
  rating: string | undefined,
): (text: string) => string {
  return rating === "good"
    ? paint.good
    : rating === "needs-improvement"
      ? paint.warn
      : rating === "poor"
        ? paint.bad
        : asIs;
}

// Three significant figures at most (typography.md): whole
// milliseconds under a second, then seconds, so 1196 ms reads 1.20 s.
export function ms(value: number | undefined): string {
  if (value === undefined) return MISSING;
  const rounded = Math.round(value);
  return Math.abs(rounded) < 1000
    ? `${rounded} ms`
    : `${(value / 1000).toPrecision(3)} s`;
}

// Bytes under 1,000, then kB and MB, so no size shows more than three
// significant figures.
export function byteSize(count: number): string {
  const rounded = Math.round(count);
  if (Math.abs(rounded) < 1000) return `${rounded} B`;
  if (Math.abs(rounded) < 999_500) {
    return `${(rounded / 1000).toPrecision(3)} kB`;
  }
  return `${(rounded / 1e6).toPrecision(3)} MB`;
}

// A duration for the closing line: seconds, or minutes and seconds past
// a minute, since a run takes seconds, not milliseconds.
export function elapsed(valueMs: number): string {
  if (valueMs < 60_000) return ms(valueMs);
  const minutes = Math.floor(valueMs / 60_000);
  return `${minutes} m ${Math.round((valueMs % 60_000) / 1000)} s`;
}

// A stopped run's closing line says how far it got, so a partial result
// never reads as a whole one.
export const stoppedLine = (
  paint: Paint,
  done: number,
  of: number,
  noun: string,
  elapsedMs: number,
): string =>
  failLine(
    paint,
    "Stopped",
    `${done} of ${plural(of, noun)} measured${SEPARATOR}${elapsed(elapsedMs)}`,
  );

// Added to a stopped run's JSON, so a program can tell a partial
// result from a whole one: its `runs` counts those that finished.
export const stoppedFields = (
  of: number,
): { ok: false; stopped: true; runsRequested: number } => ({
  ok: false,
  stopped: true,
  runsRequested: of,
});

// A run stopped before it measured enough to report (no load yet, or,
// for compare, none of one side) still ends on a line, so a person sees
// how far it got rather than nothing.
export function nothingMeasured(
  command: string,
  of: number,
  noun: string,
  elapsedMs: number,
  done = 0,
): Outcome {
  return {
    exitCode: EXIT_INTERRUPTED,
    json: {
      schemaVersion: SCHEMA_VERSION,
      command,
      ...stoppedFields(of),
      runs: 0,
      elapsedMs,
    },
    text: (_, paint) => stoppedLine(paint, done, of, noun, elapsedMs),
  };
}
