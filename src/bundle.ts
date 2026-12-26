import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { brotliCompressSync, constants } from "node:zlib";

import { nowMs } from "./env.ts";
import { TriviumError } from "./errors.ts";
import {
  byteSize,
  elapsed,
  type Outcome,
  paintChange,
  SCHEMA_VERSION,
} from "./format.ts";
import type { ResolvedConfig } from "./load-config.ts";
import {
  closingLine,
  fitted,
  headerRow,
  type Paint,
  plural,
  RULE,
  SEPARATOR,
  signed,
  truncatePath,
} from "./terminal.ts";

interface BundleInput {
  dir: string;
  // The build to compare against; hashes are ignored when matching assets.
  base: string | undefined;
  cwd: string;
  config: ResolvedConfig;
  // Every file, not only the largest FILE_LIMIT.
  all: boolean;
}

const FILE_LIMIT = 20;

// Only `<script src>` and `<link rel=modulepreload|stylesheet|icon>` load
// with the page; a prefetch or a dynamic import waits, so it's lazy.
const TAG = /<(script|link)\b((?:"[^"]*"|'[^']*'|[^>"'])*)>/gi;
const ATTRIBUTE = /([^\s=>"'/]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g;
const WITH_PAGE = new Set(["modulepreload", "stylesheet", "icon"]);
const WHITESPACE = /\s+/;
const INLINE = /<(style|script)\b[^>]*>([\s\S]*?)<\/\1>/g;
const LEADING_SLASH = /^\.?\//;
const LOAD_ORDER: readonly (string | null)[] = ["initial", "lazy", null];
// An inline block under this is a one-liner, so it gets no row.
const INLINE_MIN_BYTES = 100;

interface Sizes {
  rawBytes: number;
  gzipBytes: number;
  brotliBytes: number;
}

interface Asset extends Sizes {
  path: string;
  initial: boolean;
}

const sizesOf = (bytes: Uint8Array<ArrayBuffer>): Sizes => ({
  rawBytes: bytes.length,
  gzipBytes: Bun.gzipSync(bytes, { level: 9 }).length,
  brotliBytes: brotliCompressSync(bytes, {
    params: { [constants.BROTLI_PARAM_QUALITY]: 11 },
  }).length,
});

function linkedIn(html: string): Set<string> {
  const linked = new Set<string>();
  for (const [, tag = "", attributes = ""] of html.matchAll(TAG)) {
    const values = new Map<string, string>();
    for (const [, name = "", ...forms] of attributes.matchAll(ATTRIBUTE))
      values.set(name.toLowerCase(), forms.find((v) => v !== undefined) ?? "");
    const rel = (values.get("rel") ?? "").toLowerCase().split(WHITESPACE);
    const url =
      tag.toLowerCase() === "script"
        ? values.get("src")
        : rel.some((name) => WITH_PAGE.has(name))
          ? values.get("href")
          : undefined;
    if (url !== undefined) linked.add(url.replace(LEADING_SLASH, ""));
  }
  return linked;
}

function checkBuild(dir: string, shown: string): void {
  if (!existsSync(join(dir, "index.html"))) {
    throw new TriviumError(
      "TV_INPUT",
      `trivium bundle: no index.html in ${JSON.stringify(shown)}: pass the build's output directory`,
    );
  }
}

async function measure(dir: string, hash: RegExp) {
  const html = await Bun.file(join(dir, "index.html")).text();
  const linked = linkedIn(html);
  const byKey = new Map<string, Asset>();
  const paths = await Array.fromAsync(new Bun.Glob("**/*").scan(dir));
  for (const path of paths.sort()) {
    const bytes = await Bun.file(join(dir, path)).bytes();
    byKey.set(path.replace(hash, ""), {
      path,
      ...sizesOf(bytes),
      initial: path === "index.html" || linked.has(path),
    });
  }
  // Inline styles and scripts cost bytes no asset row shows, so they get
  // their own; the prerendered markup doesn't.
  const inline = [...html.matchAll(INLINE)]
    .map(([, tag, body]) => ({
      tag: tag ?? "",
      ...sizesOf(new TextEncoder().encode(body ?? "")),
    }))
    .filter((block) => block.rawBytes >= INLINE_MIN_BYTES);
  return { byKey, inline };
}

const totalOf = (assets: Iterable<Asset>, initial: boolean): Sizes => {
  const sum = { rawBytes: 0, gzipBytes: 0, brotliBytes: 0 };
  for (const a of assets) {
    if (a.initial !== initial) continue;
    sum.rawBytes += a.rawBytes;
    sum.gzipBytes += a.gzipBytes;
    sum.brotliBytes += a.brotliBytes;
  }
  return sum;
};

export async function runBundle(input: BundleInput): Promise<Outcome> {
  const startMs = nowMs();
  const dir = resolve(input.cwd, input.dir);
  checkBuild(dir, input.dir);
  const baseDir =
    input.base === undefined ? undefined : resolve(input.cwd, input.base);
  if (baseDir !== undefined) checkBuild(baseDir, input.base ?? "");
  const build = await measure(dir, input.config.assets.hash);
  const before = baseDir
    ? await measure(baseDir, input.config.assets.hash)
    : undefined;
  const keys = [
    ...new Set([...build.byKey.keys(), ...(before?.byKey.keys() ?? [])]),
  ];
  const assets = keys
    .map((key) => {
      const now = build.byKey.get(key);
      const was = before?.byKey.get(key);
      const change =
        before === undefined
          ? null
          : !now
            ? "removed"
            : !was
              ? "new"
              : now.gzipBytes === was.gzipBytes
                ? "same"
                : "changed";
      return {
        path: now?.path ?? was?.path ?? key,
        load: now ? (now.initial ? "initial" : "lazy") : null,
        rawBytes: now?.rawBytes ?? 0,
        gzipBytes: now?.gzipBytes ?? 0,
        brotliBytes: now?.brotliBytes ?? 0,
        baseGzipBytes: before === undefined ? null : (was?.gzipBytes ?? 0),
        change,
      };
    })
    // Initial files first, then lazy, then removed, each largest first,
    // since the first load is what a reader checks.
    .sort(
      (x, y) =>
        LOAD_ORDER.indexOf(x.load) - LOAD_ORDER.indexOf(y.load) ||
        y.gzipBytes - x.gzipBytes ||
        x.path.localeCompare(y.path),
    );
  const totals = {
    initial: totalOf(build.byKey.values(), true),
    lazy: totalOf(build.byKey.values(), false),
  };
  const baseTotals = before && {
    initial: totalOf(before.byKey.values(), true),
    lazy: totalOf(before.byKey.values(), false),
  };
  const initialCount = assets.filter((a) => a.load === "initial").length;
  const headerOf = (paint: Paint) =>
    [
      `${byteSize(totals.initial.gzipBytes)} gzip on first load, ${initialCount} of ${plural(build.byKey.size, "file")}${SEPARATOR}${byteSize(totals.lazy.gzipBytes)} lazy`,
      paint.dim(
        input.base === undefined
          ? input.dir
          : `${input.dir} against ${input.base}`,
      ),
    ].join("\n");
  const delta = (now: number, was: number | undefined, paint: Paint) =>
    was === undefined
      ? []
      : [
          now === was
            ? ""
            : paintChange(paint, now - was)(signed(now - was, byteSize)),
        ];
  const elapsedMs = nowMs() - startMs;
  return {
    exitCode: 0,
    json: {
      schemaVersion: SCHEMA_VERSION,
      ok: true,
      command: "bundle",
      dir: input.dir,
      base: input.base ?? null,
      config: input.config.file ?? null,
      summary: {
        files: build.byKey.size,
        initialFiles: initialCount,
        initialGzipBytes: totals.initial.gzipBytes,
        lazyGzipBytes: totals.lazy.gzipBytes,
      },
      assets,
      totals,
      baseTotals: baseTotals ?? null,
      inline: build.inline,
      elapsedMs,
    },
    text(format, paint) {
      const header = headerOf(paint);
      if (format === "agent") {
        const lines = [header];
        for (const a of assets) {
          const change =
            a.change === null || a.change === "same"
              ? ""
              : a.change === "changed"
                ? `, gzip ${signed(a.gzipBytes - (a.baseGzipBytes ?? 0), byteSize)}`
                : ` (${a.change})`;
          lines.push(
            a.load === null
              ? `${a.path} (removed)`
              : `${a.path} ${a.load} raw ${byteSize(a.rawBytes)} gzip ${byteSize(a.gzipBytes)} brotli ${byteSize(a.brotliBytes)}${change}`,
          );
        }
        for (const block of build.inline) {
          lines.push(
            `inline <${block.tag}> in index.html raw ${byteSize(block.rawBytes)} gzip ${byteSize(block.gzipBytes)}`,
          );
        }
        return lines.join("\n");
      }
      const head = ["", "raw", "gzip", "brotli"];
      if (before) head.push("change");
      head.push("file");
      const rows = [headerRow(paint, head)];
      const change = (now: number, was: number) =>
        paintChange(paint, now - was)(signed(now - was, byteSize));
      // The largest files, unless --all: cli.md asks that a cut say how
      // to see the rest, so the last row does.
      const shown = input.all ? assets : assets.slice(0, FILE_LIMIT);
      for (const a of shown) {
        const row =
          a.load === null
            ? ["", "", "", ""]
            : [
                a.load === "lazy" ? paint.dim(a.load) : a.load,
                byteSize(a.rawBytes),
                byteSize(a.gzipBytes),
                byteSize(a.brotliBytes),
              ];
        if (before) {
          row.push(
            a.change === "removed"
              ? paint.good("removed")
              : a.change === "same"
                ? ""
                : change(a.gzipBytes, a.baseGzipBytes ?? 0),
          );
        }
        row.push(`${a.path}${a.change === "new" ? " (new)" : ""}`);
        rows.push(row);
      }
      const hidden = assets.slice(shown.length);
      if (hidden.length > 0) {
        const gzip = hidden.reduce((sum, a) => sum + a.gzipBytes, 0);
        rows.push([
          paint.dim("…"),
          "",
          "",
          "",
          ...(before ? [""] : []),
          paint.dim(
            `${hidden.length} more, ${byteSize(gzip)} gzip; --all lists them`,
          ),
        ]);
      }
      rows.push(["", RULE, RULE, RULE, ...(before ? [RULE] : []), ""]);
      for (const which of ["initial", "lazy"] as const) {
        const t = totals[which];
        const count = assets.filter((a) => a.load === which).length;
        rows.push([
          which === "lazy" ? paint.dim(which) : which,
          byteSize(t.rawBytes),
          byteSize(t.gzipBytes),
          byteSize(t.brotliBytes),
          ...delta(t.gzipBytes, baseTotals?.[which].gzipBytes, paint),
          plural(count, "file"),
        ]);
      }
      for (const block of build.inline) {
        rows.push([
          "",
          paint.dim(byteSize(block.rawBytes)),
          paint.dim(byteSize(block.gzipBytes)),
          paint.dim(byteSize(block.brotliBytes)),
          ...(before ? [""] : []),
          paint.dim(`inline <${block.tag}> in index.html`),
        ]);
      }
      return [
        header,
        "",
        // A path that doesn't fit is cut in the middle, keeping its
        // directory and its hashed name.
        ...fitted(
          rows,
          before ? [1, 2, 3, 4] : [1, 2, 3],
          truncatePath,
          paint.dim,
        ),
        "",
        closingLine(
          paint,
          `sized ${plural(build.byKey.size, "file")} in ${elapsed(elapsedMs)}`,
        ),
      ].join("\n");
    },
  };
}
