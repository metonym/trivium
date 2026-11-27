// The text shared by every command's human and agent output.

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

// Color for the human format on a terminal only: the agent format and
// JSON are read by programs, and cli.md allows no ANSI when stdout isn't
// a terminal. Each color marks a verdict or recedes, never decorates.
export interface Paint {
  good: (text: string) => string;
  warn: (text: string) => string;
  bad: (text: string) => string;
  dim: (text: string) => string;
  bold: (text: string) => string;
  faint: (text: string) => string;
}

const asIs = (text: string) => text;

export const PLAIN: Paint = {
  good: asIs,
  warn: asIs,
  bad: asIs,
  dim: asIs,
  bold: asIs,
  faint: asIs,
};

// The 16 ANSI colors, never a fixed hex: each terminal theme defines
// its own green or gray, picked to read on its own background, light,
// dark or pink. Bun.color gives each code from a named color.
export function createPaint(): Paint {
  const wrap = (name: string) => {
    const code = Bun.color(name, "ansi-16") ?? "";
    return (text: string) =>
      code === "" || text === "" ? text : `${code}${text}\x1b[39m`;
  };
  return {
    good: wrap("green"),
    warn: wrap("olive"),
    bad: wrap("maroon"),
    // Bright black, the gray every theme dims secondary text with.
    dim: wrap("#6e7681"),
    // Bold is a weight, not a color, so it's an SGR code Bun.color can't
    // give: section heads in --help only.
    bold: (text) => (text === "" ? text : `\x1b[1m${text}\x1b[22m`),
    // Faint is the text color at lower intensity, so a table's header
    // recedes in every theme, even one whose gray is odd.
    faint: (text) => (text === "" ? text : `\x1b[2m${text}\x1b[22m`),
  };
}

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

// Missing values read "n/a", since typography.md bans the em dash.
export const MISSING = "n/a";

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

// A zero difference has no sign, so "±" only ever means noise. The
// minus is ASCII, as typography.md's notation set has no other.
export const signed = (value: number, show: (n: number) => string): string =>
  value === 0 ? show(0) : `${value > 0 ? "+" : "-"}${show(Math.abs(value))}`;

// typography.md's status-line separator, so every header splits its
// parts the same way.
export const SEPARATOR = " · ";

// A sub-row's branch, so a group's last row closes it: ├ then └.
export const branch = (index: number, count: number): string =>
  index === count - 1 ? "└ " : "├ ";

// A note under a row, indented past the label's branch, as a reason or
// a problem that would push the row past 80 columns.
export const NOTE_INDENT = "    ";

// The last line of a run that finished: what it did and how long it
// took, so a person sees it ended and why it took that long.
export function closingLine(
  paint: Paint,
  what: string,
  detail?: string,
): string {
  return `${paint.good("✓")} ${what}${detail === undefined ? "" : paint.dim(`${SEPARATOR}${detail}`)}`;
}

// A duration for the closing line: seconds, or minutes and seconds past
// a minute, since a run takes seconds, not milliseconds.
export function elapsed(valueMs: number): string {
  if (valueMs < 60_000) return ms(valueMs);
  const minutes = Math.floor(valueMs / 60_000);
  return `${minutes} m ${Math.round((valueMs % 60_000) / 1000)} s`;
}

// At a word boundary, so a label never ends mid-word; --json keeps
// it whole.
export function truncateWords(text: string, max: number): string {
  if ([...text].length <= max) return text;
  const cut = [...text].slice(0, max - 1).join("");
  const space = cut.lastIndexOf(" ");
  return `${(space > max / 2 ? cut.slice(0, space) : cut).replace(/[\s,;:]+$/, "")}…`;
}

// Since the file name matters more than its folders, and its first and
// last words more than its middle, folders go from the left first, then
// the stem's middle words, and the build hash and extension always stay,
// as in …/carbon-…DataTableSkeleton-Lp9Rk3Ds.js.
const HASH_TAIL = /[-.][^-./]+\.\w+$/;
const WORD_END = /(?<=[-_.])/;
const width = (text: string) => [...text].length;

export function truncatePath(path: string, max: number): string {
  if (width(path) <= max) return path;
  const parts = path.split("/");
  const name = parts.pop() ?? path;
  for (let keep = parts.length - 1; keep >= 0; keep--) {
    const candidate = `…/${[...parts.slice(parts.length - keep), name].join("/")}`;
    if (width(candidate) <= max) return candidate;
  }
  const prefix = parts.length > 0 ? "…/" : "";
  const tail = HASH_TAIL.exec(name)?.[0] ?? "";
  const stem = name.slice(0, name.length - tail.length);
  const room = max - width(prefix) - width(tail) - 1;
  if (room < 4)
    return `${prefix}…${[...name].slice(-(max - width(prefix) - 1)).join("")}`;
  const words = stem.split(WORD_END);
  const first = words[0] ?? "";
  let end = "";
  for (let i = words.length - 1; i > 0; i--) {
    const word = words[i] ?? "";
    if (width(first) + 1 + width(word + end) > room) break;
    end = word + end;
  }
  return end === ""
    ? `${prefix}${[...stem].slice(0, room).join("")}…${tail}`
    : `${prefix}${first}…${end}${tail}`;
}

// A mark in the left margin for a row that needs work, in its rating's
// color, so a scan finds what to fix while the numbers stay plain.
export function withGutter(
  lines: readonly string[],
  marks: ReadonlyMap<number, (text: string) => string>,
): string[] {
  return lines.map((line, i) => {
    const mark = marks.get(i);
    return mark === undefined ? line : `${mark("▌")}${line.slice(1)}`;
  });
}

const MEASURE = 80;

// A cell that draws a rule as wide as its column, so totals read apart
// from the rows above them.
export const RULE = "\u0000rule";

// Numbers right-align (typography.md, Blocks), so the columns in
// `right` pad on the left. A left-aligned last cell is left ragged,
// since padding it would only add trailing spaces.
export function aligned(
  table: readonly (readonly string[])[],
  rightColumns: readonly number[] = [],
  paintRule: (text: string) => string = asIs,
  indent = "  ",
): string[] {
  const blank = (cell: string) => cell === "" || cell === RULE;
  // A column empty in every row, such as noise from one run, is left
  // out, or it would print as a double gap.
  const used = new Set(
    table.flatMap((row) => row.flatMap((cell, i) => (blank(cell) ? [] : [i]))),
  );
  const keep = (row: readonly string[]) => row.filter((_, i) => used.has(i));
  const rows = table.map(keep);
  const right = [...used]
    .sort((a, b) => a - b)
    .flatMap((column, i) => (rightColumns.includes(column) ? [i] : []));
  // Bun.stringWidth skips ANSI codes, so a colored cell pads as wide as
  // it shows.
  const width = (cell: string) => (cell === RULE ? 0 : Bun.stringWidth(cell));
  const widths: number[] = [];
  for (const row of rows) {
    for (const [i, cell] of row.entries()) {
      if (i === row.length - 1 && !right.includes(i)) continue;
      widths[i] = Math.max(widths[i] ?? 0, width(cell));
    }
  }
  const pad = (cell: string, i: number) =>
    " ".repeat(Math.max(0, (widths[i] ?? 0) - width(cell)));
  const columnsWidth = (from: number, to: number) =>
    widths.slice(from, to).reduce((sum, w) => sum + w + 2, 0);
  return rows.map((row) => {
    const first = row.indexOf(RULE);
    if (first !== -1) {
      const last = row.lastIndexOf(RULE);
      const line = "─".repeat(columnsWidth(first, last + 1) - 2);
      return `${indent}${" ".repeat(columnsWidth(0, first))}${paintRule(line)}`;
    }
    // An empty row is a blank line, with no indent left trailing.
    return `${indent}${row
      .map((cell, i) =>
        right.includes(i)
          ? pad(cell, i) + cell
          : i === row.length - 1
            ? cell
            : cell + pad(cell, i),
      )
      .join("  ")}`.trimEnd();
  });
}

// aligned, with a row that overflows the measure shortened in its last
// cell by `shrink`, by just its overflow. Other rows, the header and a
// colored cell, which a cut would break, stay as they are.
export function fitted(
  table: readonly (readonly string[])[],
  rightColumns: readonly number[],
  shrink: (text: string, max: number) => string,
  paintRule: (text: string) => string = asIs,
): string[] {
  const lines = aligned(table, rightColumns, paintRule);
  if (lines.every((line) => Bun.stringWidth(line) <= MEASURE)) return lines;
  const shrunk = table.map((row, r) => {
    const over = Bun.stringWidth(lines[r] ?? "") - MEASURE;
    const last = row.length - 1;
    const cell = row[last] ?? "";
    if (r === 0 || over <= 0 || cell === RULE || cell.includes("\x1b")) {
      return row;
    }
    const copy = [...row];
    copy[last] = shrink(cell, Bun.stringWidth(cell) - over);
    return copy;
  });
  return aligned(shrunk, rightColumns, paintRule);
}

// Lines with notes under some of them, keyed by the line's index, so a
// note follows its row without widening the table.
export function withNotes(
  lines: readonly string[],
  notes: ReadonlyMap<number, readonly string[]>,
): string[] {
  return lines.flatMap((line, i) => [line, ...(notes.get(i) ?? [])]);
}

// A table's header row is read once, then consulted, so it takes the
// smallest effective difference: faint, no rule (design.md, data-ink).
export const headerRow = (paint: Paint, cells: readonly string[]): string[] =>
  cells.map((cell) => paint.faint(cell));

export const plural = (count: number, one: string, many = `${one}s`): string =>
  `${count} ${count === 1 ? one : many}`;
