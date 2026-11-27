// The codes `--json` prints as `error.code`, each with its cause in
// docs/agents.md, since agents branch on them; a code is never reused
// for another meaning.
type TriviumErrorCode =
  | "TV_USAGE"
  | "TV_CONFIG"
  | "TV_UNSUPPORTED"
  | "TV_TIMEOUT"
  | "TV_INPUT"
  | "TV_INTERNAL";

// One kind per code, so a caller branches on what to do without
// knowing every code.
type TriviumErrorKind = "usage" | "config" | "browser" | "input" | "other";

const KIND_BY_CODE = {
  TV_USAGE: "usage",
  TV_CONFIG: "config",
  TV_UNSUPPORTED: "browser",
  TV_TIMEOUT: "browser",
  TV_INPUT: "input",
  TV_INTERNAL: "other",
} as const satisfies Record<TriviumErrorCode, TriviumErrorKind>;

// The one error class, so main.ts can tell an error raised on purpose
// from a bug, which it reports as TV_INTERNAL.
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
