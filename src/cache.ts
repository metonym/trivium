import { mapLimit } from "./bounded.ts";
import { nowMs } from "./env.ts";
import { TriviumError } from "./errors.ts";
import { elapsed, type Outcome, SCHEMA_VERSION } from "./format.ts";
import type { ResolvedConfig } from "./load-config.ts";
import { IMMUTABLE } from "./serve.ts";
import {
  closingLine,
  fitted,
  headerRow,
  NOTE_INDENT,
  type Paint,
  plural,
  SEPARATOR,
  truncatePath,
  withNotes,
} from "./terminal.ts";

// Requests to the site at once, so a crawl stays near what a browser
// opens to one host, and still fetches a page's files in a few trips.
const FETCHES_IN_FLIGHT = 32;

interface CacheInput {
  url: string;
  config: ResolvedConfig;
}

const TEXT = /\.(js|mjs|css|svg|html|json)$/;
const MAX_AGE = /max-age=(\d+)/;
const YEAR_SECONDS = 31_536_000;
// The HTML must revalidate within this, or a deploy goes unseen for
// as long.
const STALE_SECONDS = 3600;
const REGEX_SPECIAL = /[.*+?^${}()|[\]\\]/g;
const LEADING_SLASH = /^\//;
const RELATIVE = /["'`(]((?:\.\.?\/)+[\w./-]+\.\w+)["'`)]/g;

type Verdict = "ok" | "warn" | "fail";

interface FileCheck {
  path: string;
  verdict: Verdict;
  status: number;
  cacheControl: string;
  encoding: string;
  // A CDN's cache status (Cloudflare's), when there's one.
  edge: string;
  problems: string[];
}

// The verdict on one response's headers: a content-hashed asset should be
// cached a year and immutable; the HTML should revalidate, so a deploy
// shows up.
function judge(
  path: string,
  document: boolean,
  hashed: boolean,
  response: { status: number; ok: boolean; headers: Headers },
): Omit<FileCheck, "path"> {
  const cacheControl = response.headers.get("cache-control") ?? "";
  const encoding = response.headers.get("content-encoding") ?? "";
  const edge = response.headers.get("cf-cache-status") ?? "";
  const maxAge = Number(MAX_AGE.exec(cacheControl)?.[1] ?? 0);
  const problems: string[] = [];
  let failed = false;
  if (!response.ok) {
    problems.push(`HTTP ${response.status}`);
    failed = true;
  } else if (document) {
    if (cacheControl.includes("immutable") || maxAge >= STALE_SECONDS) {
      problems.push("cached too long: a deploy stays hidden");
      failed = true;
    }
  } else if (hashed) {
    if (maxAge < YEAR_SECONDS) {
      problems.push(`hashed but max-age=${maxAge}: every visit asks again`);
      failed = true;
    } else if (!cacheControl.includes("immutable")) {
      problems.push("no immutable: a reload revalidates");
    }
  }
  if (response.ok && (document || TEXT.test(path)) && encoding === "") {
    problems.push("not compressed");
  }
  return {
    verdict: failed ? "fail" : problems.length ? "warn" : "ok",
    status: response.status,
    cacheControl,
    encoding,
    edge,
    problems,
  };
}

// Crawls the page and every same-origin asset it can load: what the HTML
// links, and what those files reference in turn (lazy chunks, fonts,
// icons). A CDN's files follow that CDN's headers, so they're skipped.
export async function runCache(input: CacheInput): Promise<Outcome> {
  const startMs = nowMs();
  let page: URL;
  try {
    page = new URL(input.url);
  } catch {
    throw new TriviumError(
      "TV_USAGE",
      `trivium cache: ${JSON.stringify(input.url)} isn't a URL: pass the deployed page's http(s) URL`,
    );
  }
  const dir = input.config.assets.path
    .replace(LEADING_SLASH, "")
    .replace(REGEX_SPECIAL, "\\$&");
  // Only files under the assets path, quoted, in a template literal or in
  // `url()`, since a CDN's files follow that CDN's headers, not the site's.
  const asset = new RegExp(
    String.raw`(?:^|["'\x60(\s,])\.?\/?(${dir}[\w.-][\w./-]*\.\w+)`,
    "g",
  );
  const hash = input.config.assets.hash;

  const check = async (path: string, document: boolean) => {
    let response: Response;
    try {
      response = await fetch(new URL(path, page), {
        headers: { "accept-encoding": "br, gzip" },
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new TriviumError(
        "TV_INPUT",
        `trivium cache: ${new URL(path, page).href} didn't answer: ${message}`,
        { cause: error },
      );
    }
    const text = document || TEXT.test(path);
    const body = text ? await response.text() : "";
    if (!text) await response.arrayBuffer();
    // `search`, since `test` starts a `g` pattern where it last ended.
    const hashed = path.search(hash) !== -1;
    return {
      row: { path, ...judge(path, document, hashed, response) },
      body,
    };
  };

  const files: FileCheck[] = [];
  const seen = new Set<string>();
  const queue: string[] = [];
  const add = (path: string) => {
    if (!seen.has(path)) {
      seen.add(path);
      queue.push(path);
    }
  };
  // A chunk's `import("./panel-[hash].js")` names no assets path, so
  // relative references resolve against their own file instead.
  const enqueue = (text: string, from: string) => {
    for (const [, path] of text.matchAll(asset)) add(`/${path}`);
    for (const [, path] of text.matchAll(RELATIVE)) {
      const url = new URL(path ?? "", new URL(from, page));
      if (
        url.origin === page.origin &&
        url.pathname.startsWith(input.config.assets.path)
      ) {
        add(url.pathname);
      }
    }
  };
  const html = await check(page.pathname, true);
  files.push(html.row);
  enqueue(html.body, page.pathname);
  while (queue.length > 0) {
    // Fetched together, since each answer may queue more and a crawl
    // one by one would take a round trip per file.
    const batch = queue.splice(0).sort();
    for (const { row, body } of await mapLimit(batch, FETCHES_IN_FLIGHT, (p) =>
      check(p, false),
    )) {
      files.push(row);
      enqueue(body, row.path);
    }
  }
  const failed = files.filter((f) => f.verdict === "fail").length;
  const warned = files.filter((f) => f.verdict === "warn").length;
  const elapsedMs = nowMs() - startMs;
  // The CDN's answers, summed, so they need no column of their own.
  const edges = new Map<string, number>();
  for (const f of files) {
    if (f.edge !== "") edges.set(f.edge, (edges.get(f.edge) ?? 0) + 1);
  }
  const edge =
    edges.size === 0
      ? ""
      : `${SEPARATOR}edge ${[...edges].map(([status, count]) => `${count} ${status}`).join(", ")}`;
  const headerOf = (paint: Paint, human: boolean) =>
    [
      failed + warned === 0
        ? `${paint.good(`${files.length} of ${plural(files.length, "file")}`)} cached as they should be`
        : `${failed} of ${plural(files.length, "file")} failed${SEPARATOR}${warned} warned`,
      paint.dim(`${page.href}${human ? edge : ""}`),
    ].join("\n");
  // Advice only for what failed, so a passing page's HTML isn't blamed.
  const failing = files.filter((f) => f.verdict === "fail" && f.status < 400);
  const fixes: string[] = [];
  if (failing.some((f) => f.path !== page.pathname)) {
    fixes.push(`For hashed assets, send \`Cache-Control: ${IMMUTABLE}\`.`);
  }
  if (failing.some((f) => f.path === page.pathname)) {
    fixes.push(
      "For the HTML, send `Cache-Control: no-cache`, or a max-age under an hour.",
    );
  }
  return {
    exitCode: failed > 0 ? 1 : 0,
    json: {
      schemaVersion: SCHEMA_VERSION,
      ok: failed === 0,
      command: "cache",
      url: page.href,
      config: input.config.file ?? null,
      summary: { files: files.length, failed, warned },
      files,
      elapsedMs,
    },
    text(format, paint) {
      const header = headerOf(paint, format === "human");
      if (format === "agent") {
        const lines = [header];
        for (const f of files) {
          if (f.verdict === "ok") continue;
          lines.push(
            `${f.verdict} ${f.path}: ${f.problems.join("; ")} (cache-control: ${f.cacheControl || "none"})`,
          );
        }
        if (files.length > failed + warned) {
          lines.push(
            `ok: ${files.length - failed - warned} more; --format human lists them`,
          );
        }
        lines.push(...fixes);
        return lines.join("\n");
      }
      const verdictPaint = (verdict: Verdict) =>
        verdict === "fail"
          ? paint.bad
          : verdict === "warn"
            ? paint.warn
            : paint.good;
      // cache-control before the path, so a long path is what gets cut,
      // in the middle; no encoding column, as a missing one is already
      // a warning.
      const lines = fitted(
        [
          headerRow(paint, ["", "cache-control", "path"]),
          ...files.map((f) => [
            verdictPaint(f.verdict)(f.verdict),
            f.cacheControl === "" ? paint.dim("none") : f.cacheControl,
            f.path,
          ]),
        ],
        [],
        truncatePath,
      );
      // A file's problems go under it, so a long reason can't push the
      // row past 80 columns.
      const notes = new Map<number, string[]>();
      for (const [i, f] of files.entries()) {
        if (f.problems.length > 0) {
          notes.set(
            i + 1,
            f.problems.map(
              (p) => `${NOTE_INDENT}${verdictPaint(f.verdict)(`└ ${p}`)}`,
            ),
          );
        }
      }
      return [
        header,
        "",
        ...withNotes(lines, notes),
        ...(fixes.length > 0 ? ["", ...fixes] : []),
        // A check only on a run that passed.
        ...(failed > 0
          ? []
          : [
              "",
              // A warning withholds the pass, though it doesn't fail.
              warned === 0
                ? closingLine(
                    paint,
                    "Headers pass",
                    `checked ${plural(files.length, "file")} in ${elapsed(elapsedMs)}`,
                  )
                : closingLine(
                    paint,
                    `checked ${plural(files.length, "file")} in ${elapsed(elapsedMs)}`,
                    `${warned} warned`,
                  ),
            ]),
      ].join("\n");
    },
  };
}
