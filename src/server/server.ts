/**
 * The board's HTTP server: the web app, the JSON API every CLI verb goes through, the event stream the browser
 * listens on, and the fresh relay ports `tabula open` hands to VS Code.
 */
import { createReadStream, existsSync, statSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { connect, createServer as createTcpServer } from "node:net";
import { extname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { Refused, type Card, type Region } from "../core/board.js";
import { queueOrder, USER } from "../core/comments.js";
import { CommentStore } from "./comments.js";
import { Runner, type CardState } from "./runner.js";
import { BoardStore } from "./store.js";

const WEB_DIST = fileURLToPath(new URL("../../web/dist", import.meta.url));
const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript",
  ".css": "text/css",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".json": "application/json",
  ".woff2": "font/woff2",
  ".jpg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".wasm": "application/wasm",
};

type Handler = (req: IncomingMessage, params: string[], body: Record<string, unknown>) => Promise<unknown> | unknown;

export class BoardServer {
  readonly store: BoardStore;
  readonly runner: Runner;
  readonly comments: CommentStore;
  private clients = new Set<ServerResponse>();
  private routes: [string, RegExp, Handler][] = [];
  private http: Server | null = null;
  port = 0;
  private loads = new Map<number, number>();

  constructor(root: string, python?: string) {
    this.store = new BoardStore(root);
    this.runner = new Runner(this.store, python ?? this.store.board.python ?? process.env.TABULA_PYTHON ?? "python3", (page, card, state) =>
      this.emit({ type: "card-state", page, card, state: this.publicState(state) }),
    );
    this.comments = new CommentStore(this.store, () => `http://127.0.0.1:${this.port}`);
    this.defineRoutes();
  }

  private publicState(state: CardState) {
    return { ...state, base: state.outputKey ? `/cache/${state.outputKey}/` : null };
  }

  private cardView(card: Card) {
    return { ...card, state: this.publicState(this.runner.state(card)) };
  }

  boardView() {
    const pages = [];
    for (const id of this.store.board.pages) {
      const page = this.store.page(id);
      const cards = [];
      for (const card of this.store.cardsOf(id)) cards.push(this.cardView(card));
      pages.push({ ...page, cards });
    }
    return { title: this.store.board.title, root: this.store.root, pages };
  }

  emit(event: Record<string, unknown>): void {
    const line = `data: ${JSON.stringify(event)}\n\n`;
    for (const client of this.clients) client.write(line);
  }

  private route(method: string, pattern: string, handler: Handler): void {
    this.routes.push([method, new RegExp(`^${pattern}$`), handler]);
  }

  private refreshDependents(page: string, name: string): void {
    for (const card of this.store.cardsOf(page)) if (card.depends.includes(name)) this.runner.refresh(card);
  }

  private defineRoutes(): void {
    const text = (value: unknown, field: string, fix: string): string => {
      if (typeof value !== "string") throw new Refused(`${field} is missing`, fix);
      return value;
    };
    this.route("GET", "/api/board", () => this.boardView());
    this.route("POST", "/api/pages", (_req, _p, body) => {
      const page = this.store.addPage(text(body.id, "id", "tabula page add <id> --title <title>"), text(body.title, "title", "tabula page add <id> --title <title>"));
      this.emit({ type: "board" });
      return page;
    });
    this.route("PATCH", "/api/pages/([^/]+)", (_req, [page], body) => {
      const updated = this.store.setPageTitle(page!, text(body.title, "title", `tabula page set ${page} --title <title>`));
      this.emit({ type: "board" });
      return updated;
    });
    this.route("POST", "/api/pages/([^/]+)/variables", (_req, [page], body) => {
      const name = text(body.name, "name", "tabula var add <name> ...");
      const updated = this.store.addVariable(page!, name, body.variable);
      if (body.place !== false) {
        const box = (body.place && typeof body.place === "object" ? body.place : {}) as Record<string, number>;
        const free = this.freeSpot(page!);
        const taken = new Set(this.store.cardsOf(page!).map((c) => c.id));
        let id = `control-${name}`;
        for (let n = 2; taken.has(id); n++) id = `control-${name}-${n}`;
        this.store.addCard(page!, id, { x: box.x ?? free.x, y: box.y ?? free.y, w: box.w ?? 420, h: box.h ?? 64, control: name }, null);
      }
      this.emit({ type: "board" });
      return updated;
    });
    this.route("PUT", "/api/pages/([^/]+)/variables/([^/]+)", (_req, [page, name], body) => {
      const value = body.value;
      if (typeof value !== "string" && typeof value !== "number") throw new Refused("value is missing", `tabula var set ${name} <value>`);
      const variable = this.store.setVariable(page!, name!, value);
      this.emit({ type: "variable", page, name, variable, from: body.from ?? null });
      this.refreshDependents(page!, name!);
      return variable;
    });
    this.route("POST", "/api/pages/([^/]+)/cards", (_req, [page], body) => {
      const { id, script, ...fields } = body;
      const card = this.store.addCard(page!, text(id, "id", "tabula card add <id> ..."), fields, typeof script === "string" ? script : null);
      this.emit({ type: "board" });
      this.runner.refresh(card);
      return this.cardView(card);
    });
    this.route("PATCH", "/api/pages/([^/]+)/cards/([^/]+)", (_req, [page, id], body) => {
      const { script, from: _from, ...patch } = body;
      const before = this.store.card(page!, id!);
      const card = this.store.updateCard(page!, id!, patch, typeof script === "string" ? script : undefined);
      const rerun = typeof script === "string" || JSON.stringify(before.depends) !== JSON.stringify(card.depends);
      this.emit({ type: "card", page, card: this.cardView(card), from: body.from ?? null });
      if (rerun) this.runner.refresh(card);
      return this.cardView(card);
    });
    this.route("DELETE", "/api/pages/([^/]+)/cards/([^/]+)", (_req, [page, id]) => {
      const card = this.store.card(page!, id!);
      this.store.removeCard(page!, id!);
      this.runner.forget(card);
      this.emit({ type: "board" });
      return { removed: id };
    });
    this.route("POST", "/api/pages/([^/]+)/cards/([^/]+)/run", (_req, [page, id]) => {
      this.runner.refresh(this.store.card(page!, id!), true);
      return { queued: id };
    });
    this.route("GET", "/api/comments", () => this.comments.list());
    this.route("GET", "/api/queue", () => queueOrder(this.comments.list()));
    this.route("POST", "/api/comments", async (_req, _p, body) => {
      const region = body.region === undefined || body.region === null ? null : (body.region as Region);
      const comment = await this.comments.add(text(body.page, "page", "--page <page>"), region, text(body.text, "text", '--text "<message>"'), typeof body.author === "string" ? body.author : USER, typeof body.nonce === "string" ? body.nonce : undefined, Array.isArray(body.cards) ? body.cards.map(String) : undefined);
      this.emit({ type: "comment", comment, message: comment.thread[0] });
      return comment;
    });
    this.route("POST", "/api/comments/([^/]+)/messages", async (_req, [id], body) => {
      const comment = await this.comments.reply(id!, text(body.text, "text", '--text "<message>"'), typeof body.author === "string" ? body.author : USER);
      this.emit({ type: "comment", comment, message: comment.thread[comment.thread.length - 1] });
      return comment;
    });
    this.route("POST", "/api/comments/([^/]+)/resolve", (_req, [id], body) => {
      const comment = this.comments.resolve(id!, typeof body.author === "string" ? body.author : USER);
      this.emit({ type: "comment", comment, message: null });
      return comment;
    });
    this.route("PATCH", "/api/comments/([^/]+)", (_req, [id], body) => {
      const comment = this.comments.move(id!, typeof body.author === "string" ? body.author : USER, body.status as never, typeof body.rank === "number" ? body.rank : undefined);
      this.emit({ type: "comment", comment, message: null });
      return comment;
    });
    this.route("POST", "/api/loaded", (_req, _p, body) => {
      const port = Number(body.port);
      this.loads.set(port, (this.loads.get(port) ?? 0) + 1);
      return { ok: true };
    });
    this.route("POST", "/api/open-port", () => this.openRelay());
    this.route("POST", "/api/open-port/wait", async (_req, _p, body) => {
      const port = Number(body.port);
      const deadline = Date.now() + Math.min(Number(body.ms) || 6000, 20_000);
      while (Date.now() < deadline) {
        if ((this.loads.get(port) ?? 0) > 0) return { loaded: true };
        await new Promise((r) => setTimeout(r, 200));
      }
      return { loaded: false };
    });
  }

  /** Below every card on the page, at the left edge of the leftmost one: where a new control goes when none is given. */
  private freeSpot(page: string): { x: number; y: number } {
    let left = Infinity;
    let bottom = -Infinity;
    for (const card of this.store.cardsOf(page)) {
      left = Math.min(left, card.x);
      bottom = Math.max(bottom, card.y + card.h);
    }
    return Number.isFinite(left) ? { x: left, y: bottom + 32 } : { x: 0, y: 0 };
  }

  /** A fresh loopback port that relays bytes to this server, for a VS Code forward no earlier open has spoiled. */
  private openRelay(): Promise<{ port: number }> {
    return new Promise((done, fail) => {
      const relay = createTcpServer((socket) => {
        const upstream = connect(this.port, "127.0.0.1");
        socket.pipe(upstream).pipe(socket);
        socket.on("error", () => upstream.destroy());
        upstream.on("error", () => socket.destroy());
      });
      relay.on("error", fail);
      relay.listen(0, "127.0.0.1", () => {
        const address = relay.address();
        done({ port: typeof address === "object" && address ? address.port : 0 });
      });
    });
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const path = decodeURIComponent(url.pathname);
    if (path === "/api/events") return this.stream(res);
    if (path.startsWith("/api/")) return this.api(req, res, path);
    if (path.startsWith("/cache/")) return this.file(res, join(this.store.root, ".tabula", "cache"), path.slice("/cache/".length));
    if (path.startsWith("/comments/")) return this.file(res, this.comments.dir(), path.slice("/comments/".length));
    return this.file(res, WEB_DIST, path === "/" ? "index.html" : path.slice(1), true);
  }

  private stream(res: ServerResponse): void {
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });
    res.write(": connected\n\n");
    this.clients.add(res);
    const beat = setInterval(() => res.write(": beat\n\n"), 15_000);
    res.on("close", () => {
      clearInterval(beat);
      this.clients.delete(res);
    });
  }

  private async api(req: IncomingMessage, res: ServerResponse, path: string): Promise<void> {
    const answer = (status: number, value: unknown) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(value));
    };
    try {
      const body = await readBody(req);
      for (const [method, pattern, handler] of this.routes) {
        const match = pattern.exec(path);
        if (method === req.method && match) return answer(200, await handler(req, match.slice(1).map(decodeURIComponent), body));
      }
      answer(404, { error: `no ${req.method} ${path}`, fix: "tabula --help" });
    } catch (error) {
      if (error instanceof Refused) return answer(400, { error: error.message, fix: error.fix });
      answer(500, { error: (error as Error).stack ?? String(error), fix: "this is a tabula bug; the server log has the trace" });
    }
  }

  private file(res: ServerResponse, root: string, relative: string, fallback = false): void {
    const full = resolve(root, relative);
    const inside = full === resolve(root) || full.startsWith(resolve(root) + sep);
    let target = inside && existsSync(full) && statSync(full).isFile() ? full : null;
    if (!target && fallback && !relative.startsWith("assets/")) target = join(root, "index.html");
    if (!target || !existsSync(target)) {
      res.writeHead(404, { "content-type": "text/plain" });
      res.end(fallback ? `the web app is not built: cd ${resolve(WEB_DIST, "..")} && bunx vite build\n` : "not found\n");
      return;
    }
    res.writeHead(200, { "content-type": TYPES[extname(target)] ?? "application/octet-stream", "cache-control": "no-cache" });
    createReadStream(target).pipe(res);
  }

  async close(): Promise<void> {
    await this.comments.close();
    this.http?.close();
  }

  listen(port: number): Promise<number> {
    return new Promise((done, fail) => {
      this.http = createServer((req, res) => void this.handle(req, res));
      this.http.on("error", fail);
      this.http.listen(port, "127.0.0.1", () => {
        const address = this.http!.address();
        this.port = typeof address === "object" && address ? address.port : port;
        for (const pageId of this.store.board.pages) for (const card of this.store.cardsOf(pageId)) this.runner.refresh(card);
        done(this.port);
      });
    });
  }
}

function readBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((done, fail) => {
    if (req.method === "GET" || req.method === "DELETE") return done({});
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("error", fail);
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8").trim();
      if (!raw) return done({});
      try {
        done(JSON.parse(raw) as Record<string, unknown>);
      } catch {
        fail(new Refused("the request body is not JSON", "send a JSON object"));
      }
    });
  });
}
