// The statistics every command reports: medians, and the run-to-run noise
// around them as the median absolute deviation.

export function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[sorted.length >> 1] ?? 0;
}

export function medianAbsoluteDeviation(values: readonly number[]): number {
  const mid = median(values);
  return median(values.map((v) => Math.abs(v - mid)));
}

// A difference inside twice the noise, or under 2% of A, is noise: a
// same-build comparison read 9 ms faster without the rule. So is one
// under `resolution`, what the output can show, since a fast page's
// 0.3 ms otherwise counts as a change at zero noise.
export function isNoise(
  deltaValue: number,
  noise: number,
  base: number,
  resolution: number,
): boolean {
  return (
    Math.abs(deltaValue) < resolution ||
    Math.abs(deltaValue) <= Math.max(2 * noise, 0.02 * Math.abs(base))
  );
}

// A B, B A, A B, …: going second can be systematically faster or slower,
// so each side goes first in half the rounds.
export function alternatingOrder(rounds: number): (0 | 1)[] {
  const order: (0 | 1)[] = [];
  for (let i = 0; i < rounds; i++)
    order.push(...(i % 2 ? ([1, 0] as const) : ([0, 1] as const)));
  return order;
}
