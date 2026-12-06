/**
 * Which failure it is, stable across releases: a code is never reused for
 * another meaning, and `--json` prints it as `error.code`.
 */
export type TriviumErrorCode =
  /** An option, command or value trivium doesn't take, or one missing. */
  | "TV_USAGE"
  /** The config didn't load, has a bad key or value, or a step failed. */
  | "TV_CONFIG"
  /** The browser didn't start, or can't do what was asked of it. */
  | "TV_UNSUPPORTED"
  /** The page never became ready. */
  | "TV_TIMEOUT"
  /** A build directory without `index.html`, or a URL that didn't answer. */
  | "TV_INPUT"
  /** A failure trivium didn't anticipate: a bug. */
  | "TV_INTERNAL";

/**
 * What a caller does about an error, one kind per code: `usage`, fix the
 * command; `config`, fix the config; `browser`, start or pick another
 * browser, or check the page; `input`, pass another build or URL;
 * `other`, report it.
 */
export type TriviumErrorKind =
  "usage" | "config" | "browser" | "input" | "other";

const KIND_BY_CODE = {
  TV_USAGE: "usage",
  TV_CONFIG: "config",
  TV_UNSUPPORTED: "browser",
  TV_TIMEOUT: "browser",
  TV_INPUT: "input",
  TV_INTERNAL: "other",
} as const satisfies Record<TriviumErrorCode, TriviumErrorKind>;

/**
 * An error trivium names: its `code` says which failure, its `kind` what
 * to do. main.ts reports any other error as `TV_INTERNAL`.
 */
export class TriviumError extends Error {
  readonly code: TriviumErrorCode;
  readonly kind: TriviumErrorKind;

  constructor(code: TriviumErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "TriviumError";
    this.code = code;
    this.kind = KIND_BY_CODE[code];
  }
}

// Every error leaves as a TriviumError, so --json always has a code.
export function toTriviumError(error: unknown): TriviumError {
  if (error instanceof TriviumError) return error;
  const message = error instanceof Error ? error.message : String(error);
  return new TriviumError("TV_INTERNAL", `trivium: ${message}`, {
    cause: error,
  });
}
