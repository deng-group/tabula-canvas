/**
 * What every tabula HTTP surface shares: JSON routes that answer a refusal as 400 with its fix, an event stream, and
 * files served from inside one folder only.
 */
import { createHash } from "node:crypto";
import { createReadStream, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { extname, join, resolve, sep } from "node:path";
import { gzipSync } from "node:zlib";
import { Refused } from "../core/board.js";

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript",
  ".css": "text/css",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".json": "application/json",
  ".woff2": "font/woff2",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".wasm": "application/wasm",
  ".pdf": "application/pdf",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".txt": "text/plain; charset=utf-8",
};

export type Body = Record<string, unknown>;
type Handler = (params: string[], body: Body) => Promise<unknown> | unknown;

export class Routes {
  private routes: [string, RegExp, Handler][] = [];

  on(method: string, pattern: string, handler: Handler): void {
    this.routes.push([method, new RegExp(`^${pattern}$`), handler]);
  }

  /** Answer `path` if a route takes it; false when none does. */
  async answer(req: IncomingMessage, res: ServerResponse, path: string): Promise<boolean> {
    let found: [Handler, string[]] | null = null;
    for (const [method, pattern, handler] of this.routes) {
      const match = pattern.exec(path);
      if (method === req.method && match) {
        found = [handler, match.slice(1).map(decodeURIComponent)];
        break;
      }
    }
    if (!found) return false;
    const reply = (status: number, value: unknown) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(value));
    };
    try {
      reply(200, await found[0](found[1], await readBody(req)));
    } catch (error) {
      if (error instanceof Refused) reply(400, { error: error.message, fix: error.fix });
      else reply(500, { error: (error as Error).stack ?? String(error), fix: "this is a tabula bug; the server log has the trace" });
    }
    return true;
  }
}

export function notFound(res: ServerResponse, path: string, method = "GET"): void {
  res.writeHead(404, { "content-type": "application/json" });
  res.end(JSON.stringify({ error: `no ${method} ${path}`, fix: "tabula --help" }));
}

export function forbidden(res: ServerResponse, error: string, fix: string): void {
  res.writeHead(403, { "content-type": "application/json" });
  res.end(JSON.stringify({ error, fix }));
}

/** Server-sent events: one line of JSON per event to every listening browser. */
export class Events {
  private clients = new Set<ServerResponse>();

  listen(res: ServerResponse): void {
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });
    res.write(": connected\n\n");
    this.clients.add(res);
    const beat = setInterval(() => res.write(": beat\n\n"), 15_000);
    res.on("close", () => {
      clearInterval(beat);
      this.clients.delete(res);
    });
  }

  emit(event: Record<string, unknown>): void {
    const line = `data: ${JSON.stringify(event)}\n\n`;
    for (const client of this.clients) client.write(line);
  }

  close(): void {
    for (const client of this.clients) client.end();
    this.clients.clear();
  }
}

/** A file from inside `root`, or 404. With `fallback`, any path that is no file gets `index.html` (the web app's routes). */
export function sendFile(res: ServerResponse, root: string, relative: string, fallback = false, cache = "no-cache"): void {
  const full = resolve(root, relative);
  const inside = full === resolve(root) || full.startsWith(resolve(root) + sep);
  let target = inside && existsSync(full) && statSync(full).isFile() ? full : null;
  if (!target && fallback && !relative.startsWith("assets/")) target = join(root, "index.html");
  if (!target || !existsSync(target)) {
    res.writeHead(404, { "content-type": "text/plain" });
    res.end(fallback ? `the web app is not built: cd ${resolve(root, "..")} && bunx vite build\n` : "not found\n");
    return;
  }
  res.writeHead(200, { "content-type": TYPES[extname(target)] ?? "application/octet-stream", "cache-control": cache });
  createReadStream(target).pipe(res);
}

/** Put first in every HTML page a card frame loads: WebGL keeps its last drawn picture, so the board can copy a frame's view into the card's poster when the frame is put to sleep. */
const KEEP_DRAWN = `<script>(function(){var own=HTMLCanvasElement.prototype.getContext;HTMLCanvasElement.prototype.getContext=function(kind,options){if(kind==="webgl"||kind==="webgl2"||kind==="experimental-webgl")options=Object.assign({},options,{preserveDrawingBuffer:true});return own.call(this,kind,options);};})();</script>`;

/** What a content-addressed file (a card's output, whose folder is named by the hash of what made it) may be cached for: a frame put to sleep and woken again loads from the browser's cache. */
export const IMMUTABLE = "private, max-age=604800, immutable";

/** An inline script or style at least this long (characters) is moved out of a frame's page into the board's shared files, so the code every smart card carries (a cavitas viewer's 2.5 MB) is downloaded once and cached, not once per card. */
const SHARED_FROM = 32_768;

const JS_TYPES = new Set(["", "module", "text/javascript", "application/javascript"]);

/** Each frame page as served, by file, modification and shared address: its large inline code swapped for shared files, and its gzip. */
const framePages = new Map<string, { page: Buffer; zipped: Buffer }>();

/** Send a body, gzipped when the browser accepts it. */
function sendBody(res: ServerResponse, type: string, cache: string, page: Buffer, zipped: Buffer): void {
  const gzip = /\bgzip\b/.test(String(res.req?.headers["accept-encoding"] ?? ""));
  const headers: Record<string, string> = {
    "content-type": type,
    "cache-control": cache,
    vary: "accept-encoding",
  };
  if (gzip) headers["content-encoding"] = "gzip";
  res.writeHead(200, headers);
  res.end(gzip ? zipped : page);
}

/** Write `code` into `sharedDir` under its digest, with its gzip beside it, and return the file name. */
function share(sharedDir: string, code: string, extension: string): string {
  const name = `${createHash("sha256").update(code).digest("hex")}.${extension}`;
  const file = join(sharedDir, name);
  if (!existsSync(file)) {
    mkdirSync(sharedDir, { recursive: true });
    writeFileSync(`${file}.gz`, gzipSync(code));
    writeFileSync(file, code);
  }
  return name;
}

/** A page with every large inline script and style moved into `sharedDir` and loaded from `sharedUrl`; small ones, data blocks and scripts with a `src` stay. */
function withSharedCode(page: string, sharedDir: string, sharedUrl: string): string {
  const scripts = page.replace(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi, (whole, attributes: string, code: string) => {
    const type = /\btype\s*=\s*["']?([^"'\s>]*)/i.exec(attributes)?.[1]?.toLowerCase() ?? "";
    if (code.length < SHARED_FROM || /\bsrc\s*=/i.test(attributes) || !JS_TYPES.has(type)) return whole;
    return `<script${attributes} src="${sharedUrl}${share(sharedDir, code, "js")}"></script>`;
  });
  return scripts.replace(/<style\b([^>]*)>([\s\S]*?)<\/style>/gi, (whole, attributes: string, code: string) => {
    if (code.length < SHARED_FROM) return whole;
    return `<link rel="stylesheet"${attributes.replace(/\s*rel\s*=\s*["']?stylesheet["']?/i, "")} href="${sharedUrl}${share(sharedDir, code, "css")}">`;
  });
}

/** A file for a card frame: like `sendFile`, with an HTML page given the KEEP_DRAWN script ahead of its own and its large inline code moved into the board's shared files (`sharedDir`, served at `sharedUrl`, relative to the page), sent gzipped. */
export function sendFrameFile(res: ServerResponse, root: string, relative: string, cache: string, sharedDir: string, sharedUrl: string): void {
  const full = resolve(root, relative);
  const inside = full === resolve(root) || full.startsWith(resolve(root) + sep);
  const isHtml = extname(full) === ".html" || extname(full) === ".htm";
  if (!inside || !isHtml || !existsSync(full) || !statSync(full).isFile()) return sendFile(res, root, relative, false, cache);
  const stat = statSync(full);
  const key = `${full}:${stat.mtimeMs}:${stat.size}:${sharedUrl}`;
  let served = framePages.get(key);
  if (!served) {
    const own = readFileSync(full, "utf8");
    const head = /<head[^>]*>/i.exec(own) ?? /<!doctype[^>]*>/i.exec(own);
    const at = head ? head.index + head[0].length : 0;
    const page = Buffer.from(withSharedCode(own.slice(0, at) + KEEP_DRAWN + own.slice(at), sharedDir, sharedUrl));
    served = { page, zipped: gzipSync(page) };
    framePages.set(key, served);
  }
  sendBody(res, TYPES[".html"]!, cache, served.page, served.zipped);
}

/** A shared file written by `sendFrameFile`: named by its digest, so cached for good, and sent gzipped. */
export function sendSharedFile(res: ServerResponse, sharedDir: string, name: string): void {
  const file = join(sharedDir, name);
  if (!/^[0-9a-f]{64}\.(js|css)$/.test(name) || !existsSync(file)) {
    res.writeHead(404, { "content-type": "text/plain" });
    res.end("not found\n");
    return;
  }
  sendBody(res, TYPES[extname(name)]!, IMMUTABLE, readFileSync(file), readFileSync(`${file}.gz`));
}

export function readBody(req: IncomingMessage): Promise<Body> {
  return new Promise((done, fail) => {
    if (req.method === "GET" || req.method === "DELETE") return done({});
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("error", fail);
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8").trim();
      if (!raw) return done({});
      try {
        done(JSON.parse(raw) as Body);
      } catch {
        fail(new Refused("the request body is not JSON", "send a JSON object"));
      }
    });
  });
}

export const text = (value: unknown, field: string, fix: string): string => {
  if (typeof value !== "string") throw new Refused(`${field} is missing`, fix);
  return value;
};
