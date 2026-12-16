// The config's shape and `defineConfig`, apart from the code that loads
// it: a config imports this, and the loader imports the config, so one
// module holding both makes a cycle that deadlocks on top-level await.

/** One scripted interaction for `trivium interactions`. */
export interface Step {
  /** Names the step in reports. */
  label: string;
  /** Does the interaction, through the view's native input. */
  run: (view: Bun.WebView) => Promise<unknown>;
}

/** What's specific to one page, from `trivium.config.ts`. */
export interface Config {
  /** The page to measure when the command names none. */
  url?: string;
  /**
   * The `performance.mark()` the page sets once it's interactive, such as
   * right after `hydrate()`. Without one, trivium waits for `load`.
   */
  readyMark?: string;
  /**
   * Where the build puts content-hashed files, and how their names carry
   * the hash.
   */
  assets?: {
    /** @default "/assets/" */
    path?: string;
    /** @default /-[\w-]{8}(?=\.\w+$)/ */
    hash?: RegExp;
  };
  /** The interactions `trivium interactions` does, in order. */
  steps?: readonly Step[];
  /** An element whose first appearance `load` and `compare` time. */
  element?: { label: string; selector: string };
  /**
   * Selectors for loading indicators; `interactions` times how long any
   * is visible.
   */
  loaders?: readonly string[];
  /**
   * Limits `load` holds its medians to, exiting 1 over any: a time
   * (`"2.5s"`, `"200ms"`, or a number of milliseconds), a score for
   * `cls`, or a size (`"60kB"`, or a number of bytes). `--budget` beats
   * it key by key.
   */
  budget?: Partial<Record<BudgetKey, number | string>>;
}

/** What a budget can limit: a load metric, or the bytes of a type. */
export type BudgetKey =
  | "ttfb"
  | "fcp"
  | "lcp"
  | "cls"
  | "tbt"
  | "longestTask"
  | "ready"
  | "element"
  | "load"
  | "html"
  | "js"
  | "css"
  | "font"
  | "image"
  | "total";

/**
 * Returns `config` as given, typed, for `export default`
 * in `trivium.config.ts`.
 */
export function defineConfig(config: Config): Config {
  return config;
}
