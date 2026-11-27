// The one module that reads the environment, the clock and the working
// directory (code.md, Determinism), so a test can set what they return.

export function processEnv(): Readonly<Record<string, string | undefined>> {
  // eslint-disable-next-line no-restricted-properties -- the one env reader
  return process.env;
}

export function nowMs(): number {
  // eslint-disable-next-line no-restricted-properties -- the one clock reader
  return Date.now();
}

export function workingDirectory(): string {
  return process.cwd();
}
