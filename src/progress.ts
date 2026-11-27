import type { Paint } from "./format.ts";

// One stderr line, rewritten in place while a browser command runs, so
// a 10 to 60 second run never looks stuck. main.ts makes one only when
// stderr is a terminal, not for a coding agent or --json, and clears it
// before the result prints.
export interface Progress {
  step(text: string, doneRatio: number): void;
  clear(): void;
}

export const SILENT: Progress = { step: () => {}, clear: () => {} };

const BAR_WIDTH = 20;
const CLEAR_LINE = "\r\x1b[2K";

export function createProgress(
  write: (text: string) => void,
  paint: Paint,
  nowMs: () => number,
): Progress {
  const startMs = nowMs();
  let text = "";
  let doneRatio = 0;
  const render = () => {
    const done = Math.round(Math.min(1, Math.max(0, doneRatio)) * BAR_WIDTH);
    // Done and to-do differ in shape as well as color, so the bar reads
    // without color too.
    const bar =
      paint.good("━".repeat(done)) + paint.dim("─".repeat(BAR_WIDTH - done));
    const seconds = Math.floor((nowMs() - startMs) / 1000);
    write(`${CLEAR_LINE}${bar}  ${text}${paint.dim(` · ${seconds} s`)}`);
  };
  // A tick each second, so the clock moves while a load is in flight.
  const timer = setInterval(render, 1000);
  timer.unref();
  return {
    step(next, ratio) {
      text = next;
      doneRatio = ratio;
      render();
    },
    clear() {
      clearInterval(timer);
      write(CLEAR_LINE);
    },
  };
}
