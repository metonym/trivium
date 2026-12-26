import { join, normalize } from "node:path";

// compare's server for a build directory, as a host serves one in
// production: gzip, an ETag, and `max-age=0` so each visit revalidates;
// with `immutable`, the hashed assets get a year. It's internal: serving
// a build is deserved's job.

const REVALIDATE = "public, max-age=0";
export const IMMUTABLE = "public, max-age=31536000, immutable";

export interface BuildServer {
  url: string;
  stop(): void;
}

// Port 0, a fresh one, so a stale server left on a fixed port can never
// answer for it.
export function serveBuild(
  root: string,
  options: { immutable: boolean; assetsPath: string },
): BuildServer {
  // With its slash, so a sibling folder that starts with its name isn't in.
  const inside = normalize(join(root, "/"));
  const server = Bun.serve({
    port: 0,
    async fetch(request) {
      let path = decodeURIComponent(new URL(request.url).pathname);
      if (path.endsWith("/")) path += "index.html";
      const resolved = normalize(join(root, path));
      if (!resolved.startsWith(inside)) {
        return new Response("Not found", { status: 404 });
      }
      const file = Bun.file(resolved);
      if (!(await file.exists())) {
        return new Response("Not found", { status: 404 });
      }
      const bytes = await file.bytes();
      const etag = `"${Bun.hash(bytes).toString(16)}"`;
      const cacheControl =
        options.immutable && path.startsWith(options.assetsPath)
          ? IMMUTABLE
          : REVALIDATE;
      if (request.headers.get("if-none-match") === etag) {
        return new Response(null, {
          status: 304,
          headers: { etag, "cache-control": cacheControl },
        });
      }
      return new Response(Bun.gzipSync(bytes), {
        headers: {
          "content-encoding": "gzip",
          "content-type": file.type,
          "cache-control": cacheControl,
          etag,
        },
      });
    },
  });
  return { url: server.url.href, stop: () => void server.stop(true) };
}
