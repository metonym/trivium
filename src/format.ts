// The text shared by every command's human and agent output, beyond
// terminal.ts: trivium's units and ratings.

import { MISSING, type Paint } from "./terminal.ts";

export type Format = "human" | "agent" | "json";

export const FORMATS: readonly Format[] = ["human", "agent", "json"];

export const SCHEMA_VERSION = 1;

// A command returns all three forms, so main.ts picks one without the
// command knowing which.
export interface Outcome {
  exitCode: 0 | 1;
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
