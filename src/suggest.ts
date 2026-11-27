// "did you mean": the closest of `options` to `input`, if it's close
// enough to be a typo rather than another word.

function distance(a: string, b: string): number {
  let previous = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const current = [i];
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      current[j] = Math.min(
        (previous[j] ?? 0) + 1,
        (current[j - 1] ?? 0) + 1,
        (previous[j - 1] ?? 0) + cost,
      );
    }
    previous = current;
  }
  return previous[b.length] ?? 0;
}

function findClosest(
  input: string,
  options: readonly string[],
): string | undefined {
  let best: string | undefined;
  let bestDistance = Math.max(2, Math.floor(input.length / 3)) + 1;
  for (const option of options) {
    const d = distance(input, option);
    if (d < bestDistance) {
      best = option;
      bestDistance = d;
    }
  }
  return best;
}

export function didYouMean(
  input: string,
  options: readonly string[],
  quote: (option: string) => string = (option) => option,
): string {
  const closest = findClosest(input, options);
  return closest === undefined ? "" : ` (did you mean ${quote(closest)}?)`;
}
