/**
 * One board's app under its address `/<token>/`: the JSON API every CLI verb goes through, the event stream its
 * browsers listen on, its output cache and its comment screenshots. The workspace server mounts one per board.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { join } from "node:path";
import { Refused, type Card, type Region } from "../core/board.js";
import { queueOrder, USER } from "../core/comments.js";
import { CommentStore } from "./comments.js";
import { Events, Routes, sendFile, text } from "./http.js";
import { Runner, type CardState } from "./runner.js";
import { BoardStore } from "./store.js";

export class BoardApp {
  readonly store: BoardStore;
  readonly runner: Runner;
  readonly comments: CommentStore;
  readonly token: string;
  private events = new Events();
  private routes = new Routes();

  /** `origin` is the server's own address, e.g. `http://127.0.0.1:4400`, for the comment screenshots. */
  constructor(root: string, origin: () => string) {
    this.store = new BoardStore(root);
    this.token = this.store.ensureToken();
    this.runner = new Runner(this.store, this.store.board.python ?? process.env.TABULA_PYTHON ?? "python3", (page, card, state) =>
      this.emit({ type: "card-state", page, card, state: this.publicState(state) }),
    );
    this.comments = new CommentStore(this.store, () => `${origin()}/${this.token}`);
    this.defineRoutes();
    for (const pageId of this.store.board.pages) for (const card of this.store.cardsOf(pageId)) this.runner.refresh(card);
  }

  private publicState(state: CardState) {
    return { ...state, base: state.outputKey ? `/${this.token}/cache/${state.outputKey}/` : null };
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
    return { title: this.store.board.title, token: this.token, root: this.store.root, pages };
  }

  emit(event: Record<string, unknown>): void {
    this.events.emit(event);
  }

  private refreshDependents(page: string, name: string): void {
    for (const card of this.store.cardsOf(page)) if (card.depends.includes(name)) this.runner.refresh(card);
  }

  private defineRoutes(): void {
    this.routes.on("GET", "/api/board", () => this.boardView());
    this.routes.on("POST", "/api/pages", (_p, body) => {
      const page = this.store.addPage(text(body.id, "id", "tabula page add <id> --title <title>"), text(body.title, "title", "tabula page add <id> --title <title>"));
      this.emit({ type: "board" });
      return page;
    });
    this.routes.on("PATCH", "/api/pages/([^/]+)", ([page], body) => {
      const updated = this.store.setPageTitle(page!, text(body.title, "title", `tabula page set ${page} --title <title>`));
      this.emit({ type: "board" });
      return updated;
    });
    this.routes.on("DELETE", "/api/pages/([^/]+)", ([page]) => {
      for (const card of this.store.cardsOf(page!)) this.runner.forget(card);
      const kept = this.store.removePage(page!);
      this.emit({ type: "board" });
      return { removed: page, kept };
    });
    this.routes.on("POST", "/api/pages/([^/]+)/variables", ([page], body) => {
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
    this.routes.on("PUT", "/api/pages/([^/]+)/variables/([^/]+)", ([page, name], body) => {
      const value = body.value;
      if (typeof value !== "string" && typeof value !== "number") throw new Refused("value is missing", `tabula var set ${name} <value>`);
      const variable = this.store.setVariable(page!, name!, value);
      this.emit({ type: "variable", page, name, variable, from: body.from ?? null });
      this.refreshDependents(page!, name!);
      return variable;
    });
    this.routes.on("POST", "/api/pages/([^/]+)/cards", ([page], body) => {
      const { id, script, ...fields } = body;
      const card = this.store.addCard(page!, text(id, "id", "tabula card add <id> ..."), fields, typeof script === "string" ? script : null);
      this.emit({ type: "board" });
      this.runner.refresh(card);
      return this.cardView(card);
    });
    this.routes.on("PATCH", "/api/pages/([^/]+)/cards/([^/]+)", ([page, id], body) => {
      const { script, from: _from, ...patch } = body;
      const before = this.store.card(page!, id!);
      const card = this.store.updateCard(page!, id!, patch, typeof script === "string" ? script : undefined);
      const rerun = typeof script === "string" || JSON.stringify(before.depends) !== JSON.stringify(card.depends);
      this.emit({ type: "card", page, card: this.cardView(card), from: body.from ?? null });
      if (rerun) this.runner.refresh(card);
      return this.cardView(card);
    });
    this.routes.on("DELETE", "/api/pages/([^/]+)/cards/([^/]+)", ([page, id]) => {
      const card = this.store.card(page!, id!);
      this.store.removeCard(page!, id!);
      this.runner.forget(card);
      this.emit({ type: "board" });
      return { removed: id };
    });
    this.routes.on("POST", "/api/pages/([^/]+)/cards/([^/]+)/run", ([page, id]) => {
      this.runner.refresh(this.store.card(page!, id!), true);
      return { queued: id };
    });
    this.routes.on("GET", "/api/comments", () => this.comments.list());
    this.routes.on("GET", "/api/queue", () => queueOrder(this.comments.list()));
    this.routes.on("POST", "/api/comments", async (_p, body) => {
      const region = body.region === undefined || body.region === null ? null : (body.region as Region);
      const comment = await this.comments.add(text(body.page, "page", "--page <page>"), region, text(body.text, "text", '--text "<message>"'), typeof body.author === "string" ? body.author : USER, typeof body.nonce === "string" ? body.nonce : undefined, Array.isArray(body.cards) ? body.cards.map(String) : undefined);
      this.emit({ type: "comment", comment, message: comment.thread[0] });
      return comment;
    });
    this.routes.on("POST", "/api/comments/([^/]+)/messages", async ([id], body) => {
      const comment = await this.comments.reply(id!, text(body.text, "text", '--text "<message>"'), typeof body.author === "string" ? body.author : USER);
      this.emit({ type: "comment", comment, message: comment.thread[comment.thread.length - 1] });
      return comment;
    });
    this.routes.on("POST", "/api/comments/([^/]+)/resolve", ([id], body) => {
      const comment = this.comments.resolve(id!, typeof body.author === "string" ? body.author : USER);
      this.emit({ type: "comment", comment, message: null });
      return comment;
    });
    this.routes.on("PATCH", "/api/comments/([^/]+)", ([id], body) => {
      const comment = this.comments.move(id!, typeof body.author === "string" ? body.author : USER, body.status as never, typeof body.rank === "number" ? body.rank : undefined);
      this.emit({ type: "comment", comment, message: null });
      return comment;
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

  /** Answer a request whose path, after `/<token>`, is `path`. */
  async handle(req: IncomingMessage, res: ServerResponse, path: string): Promise<boolean> {
    if (path === "/api/events") {
      this.events.listen(res);
      return true;
    }
    if (path.startsWith("/api/")) return this.routes.answer(req, res, path);
    if (path.startsWith("/cache/")) return (sendFile(res, join(this.store.root, ".tabula", "cache"), path.slice("/cache/".length)), true);
    if (path.startsWith("/comments/")) return (sendFile(res, this.comments.dir(), path.slice("/comments/".length)), true);
    return false;
  }

  async close(): Promise<void> {
    this.events.close();
    await this.comments.close();
  }
}
