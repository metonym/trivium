import { existsSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";

import { type BudgetLimits, parseBudgetConfig } from "./budget.ts";
import type { Step } from "./config.ts";
import { TriviumError } from "./errors.ts";
import { didYouMean } from "./suggest.ts";

const NAMES = ["trivium.config.ts", "trivium.config.json"];
const KEYS = [
  "url",
  "readyMark",
  "assets",
  "steps",
  "element",
  "loaders",
  "budget",
];
const ASSET_KEYS = ["path", "hash"];
const ELEMENT_KEYS = ["label", "selector"];
const STEP_KEYS = ["label", "run"];

// Vite's `name-[hash].ext`, an 8-character hash, so a Vite build needs
// no setting.
const DEFAULT_HASH = /-[\w-]{8}(?=\.\w+$)/;

export interface ResolvedConfig {
  // Where it came from, relative to the working directory; undefined when
  // no file was found, so everything is a default.
  file: string | undefined;
  url: string | undefined;
  readyMark: string | undefined;
  assets: { path: string; hash: RegExp };
  steps: readonly Step[];
  element: { label: string; selector: string } | undefined;
  loaders: readonly string[];
  budget: BudgetLimits;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isStepRun = (value: unknown): value is Step["run"] =>
  typeof value === "function";

// Like git finding its root: the first directory up from `from` with a
// config, stopping at a package.json so another project's never applies.
export function findConfig(from: string): string | undefined {
  for (let dir = resolve(from); ; dir = dirname(dir)) {
    for (const name of NAMES) {
      const path = join(dir, name);
      if (existsSync(path)) return path;
    }
    if (existsSync(join(dir, "package.json")) || dirname(dir) === dir) {
      return undefined;
    }
  }
}

function unknownKeys(
  where: string,
  value: Record<string, unknown>,
  known: readonly string[],
  problems: string[],
): void {
  for (const key of Object.keys(value)) {
    if (!known.includes(key)) {
      problems.push(
        `${where}unknown key "${key}"${didYouMean(key, known, (k) => `"${k}"`)}`,
      );
    }
  }
}

function optionalString(
  value: Record<string, unknown>,
  key: string,
  where: string,
  problems: string[],
): string | undefined {
  const found = value[key];
  if (found === undefined) return undefined;
  if (typeof found === "string" && found !== "") return found;
  problems.push(`${where}${key}: expected a non-empty string`);
  return undefined;
}

// Checks what the editor can't: a `.json` config, and computed values.
// Every problem at once (config.md, Validation).
export function parseConfig(
  raw: unknown,
  file: string | undefined,
): ResolvedConfig {
  const problems: string[] = [];
  const config = isRecord(raw) ? raw : {};
  if (!isRecord(raw)) problems.push("expected an object as the default export");
  unknownKeys("", config, KEYS, problems);

  const url = optionalString(config, "url", "", problems);
  const readyMark = optionalString(config, "readyMark", "", problems);

  let assets = { path: "/assets/", hash: DEFAULT_HASH };
  if (config.assets !== undefined) {
    if (isRecord(config.assets)) {
      unknownKeys("assets.", config.assets, ASSET_KEYS, problems);
      const path = optionalString(config.assets, "path", "assets.", problems);
      const hash = config.assets.hash;
      let pattern = DEFAULT_HASH;
      if (hash instanceof RegExp) pattern = hash;
      else if (typeof hash === "string") {
        try {
          pattern = new RegExp(hash);
        } catch (error) {
          problems.push(
            `assets.hash: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      } else if (hash !== undefined) {
        problems.push(
          "assets.hash: expected a RegExp, or its source as a string",
        );
      }
      assets = { path: path ?? assets.path, hash: pattern };
    } else problems.push("assets: expected an object with path and hash");
  }

  const steps: Step[] = [];
  if (config.steps !== undefined) {
    if (Array.isArray(config.steps)) {
      for (const [i, step] of config.steps.entries()) {
        const where = `steps[${i}].`;
        if (!isRecord(step)) {
          problems.push(`steps[${i}]: expected { label, run }`);
          continue;
        }
        unknownKeys(where, step, STEP_KEYS, problems);
        const label = optionalString(step, "label", where, problems);
        if (label === undefined && step.label === undefined) {
          problems.push(`${where}label: missing`);
        }
        if (!isStepRun(step.run)) {
          problems.push(`${where}run: expected a function of the view`);
        } else if (label !== undefined) steps.push({ label, run: step.run });
      }
    } else problems.push("steps: expected a list of { label, run }");
  }

  let element: ResolvedConfig["element"];
  if (config.element !== undefined) {
    if (isRecord(config.element)) {
      unknownKeys("element.", config.element, ELEMENT_KEYS, problems);
      const label = optionalString(
        config.element,
        "label",
        "element.",
        problems,
      );
      const selector = optionalString(
        config.element,
        "selector",
        "element.",
        problems,
      );
      if (label !== undefined && selector !== undefined) {
        element = { label, selector };
      } else if (
        config.element.label === undefined ||
        config.element.selector === undefined
      ) {
        problems.push("element: expected { label, selector }");
      }
    } else problems.push("element: expected { label, selector }");
  }

  const loaders: string[] = [];
  if (config.loaders !== undefined) {
    if (
      Array.isArray(config.loaders) &&
      config.loaders.every((s) => typeof s === "string" && s !== "")
    ) {
      for (const selector of config.loaders) {
        if (typeof selector === "string") loaders.push(selector);
      }
    } else problems.push("loaders: expected a list of CSS selectors");
  }

  const budget = parseBudgetConfig(config.budget, problems);

  if (problems.length > 0) {
    const name = file ?? "config";
    throw new TriviumError(
      "TV_CONFIG",
      `trivium config: ${name}: ${problems.join(`; ${name}: `)}`,
    );
  }
  return { file, url, readyMark, assets, steps, element, loaders, budget };
}

// The config `--config` names, else the one found from `cwd`, else none.
export async function loadConfig(
  explicit: string | undefined,
  cwd: string,
): Promise<ResolvedConfig> {
  const path =
    explicit === undefined ? findConfig(cwd) : resolve(cwd, explicit);
  if (path === undefined) return parseConfig({}, undefined);
  const shown = relative(cwd, path) || path;
  if (!existsSync(path)) {
    throw new TriviumError(
      "TV_CONFIG",
      `trivium config: no file at ${shown}: check the --config path`,
    );
  }
  let raw: unknown;
  try {
    if (path.endsWith(".json")) raw = await Bun.file(path).json();
    else {
      const module: unknown = await import(path);
      raw = isRecord(module) ? module.default : undefined;
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new TriviumError(
      "TV_CONFIG",
      `trivium config: ${shown} didn't load: ${message}`,
      { cause: error },
    );
  }
  return parseConfig(raw, shown);
}
