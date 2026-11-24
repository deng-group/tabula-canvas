/**
 * One board's app under its address `/<token>/`: the JSON API every CLI verb goes through, the event stream its
 * browsers listen on, its output cache and its comment screenshots. The workspace server mounts one per board.
 *
 * Layout rules the server keeps, so an agent never computes coordinates it does not want to: a card takes the height
 * of its content (the browser measures it and sends `fit`); the cards below a card that grows or shrinks move with it;
 * the cards of a column stack sit one under another, `gap` apart; moving a section moves the cards inside it.
 */
import { unwatchFile, watchFile, existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { basename, dirname, extname, isAbsolute, join } from "node:path";
import MiniSearch from "minisearch";
import ogs from "open-graph-scraper";
import { HEADER_SPACE, layoutThreads, normaliseThreads, type ThreadLayout } from "../core/layout.js";
import { citationsIn, fillValues, footprint, groupOf, LINK_TARGETS, parseLink, Refused, runs, SCREEN, type Card, type Group, type Page, type Region, type Thread } from "../core/board.js";
import { queueOrder, USER } from "../core/comments.js";
import type { Citations } from "./citations.js";
import { CommentStore } from "./comments.js";
import { Posters } from "./posters.js";
import { Events, notFound, Routes, sendFile, sendFrameFile, text, type Body } from "./http.js";
import { Runner, type CardState } from "./runner.js";
import { BoardStore, writeAtomic } from "./store.js";

export const GAP = 24;

export interface BoardAppOptions {
  /** The tokens of every board the server holds, so a link to another board can be checked. */
  boards: () => string[];
  citations: Citations | null;
  /** BibTeX files whose keys citations may use, besides the board's own references.bib. */
  bibFiles: string[];
}

export interface Problem {
  kind: "overlap" | "cut-off" | "off-screen" | "broken-link" | "failed" | "stale" | "unresolved" | "missing-file" | "citation";
  page: string;
  card: string;
  message: string;
  fix: string;
}

export interface SearchEntry {
  id: string;
  board: string;
  boardTitle: string;
  page: string;
  pageTitle: string;
  card: string;
  title: string;
  text: string;
}

const isUrl = (value: string) => /^https?:\/\//.test(value);
const sharesWidth = (a: Card, b: Card) => a.x < b.x + b.w && b.x < a.x + a.w;
const overlaps = (a: Card, b: Card) => sharesWidth(a, b) && a.y < b.y + footprint(b) && b.y < a.y + footprint(a);
const inside = (card: Card, box: Card) => card.x >= box.x && card.y >= box.y && card.x + card.w <= box.x + box.w && card.y + footprint(card) <= box.y + box.h;

function stripTags(html: string): string {
  return html.replace(/<(script|style)[\s\S]*?<\/\1>/gi, " ").replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();
}

/** The entries matching the words, best first, each with a short piece of its text around the first match. */
export function searchIn(entries: SearchEntry[], query: string): (Omit<SearchEntry, "text"> & { snippet: string })[] {
  const index = new MiniSearch<SearchEntry>({ fields: ["title", "text", "pageTitle", "boardTitle"], storeFields: ["board", "boardTitle", "page", "pageTitle", "card", "title", "text"], searchOptions: { prefix: true, fuzzy: 0.15, boost: { title: 3 } } });
  index.addAll(entries);
  const first = query.trim().split(/\s+/)[0]?.toLowerCase() ?? "";
  const found: (Omit<SearchEntry, "text"> & { snippet: string })[] = [];
  for (const hit of index.search(query).slice(0, 30)) {
    const words = String(hit.text);
    const at = Math.max(0, words.toLowerCase().indexOf(first));
    found.push({ id: hit.id as string, board: hit.board, boardTitle: hit.boardTitle, page: hit.page, pageTitle: hit.pageTitle, card: hit.card, title: hit.title, snippet: words.slice(Math.max(0, at - 60), at + 120).trim() });
  }
  return found;
}

export class BoardApp {
  readonly store: BoardStore;
  readonly runner: Runner;
  readonly comments: CommentStore;
  readonly token: string;
  private readonly posters: Posters;
  private events = new Events();
  private routes = new Routes();
  private followed = new Map<string, number>();
  private overflow = new Map<string, number>();
  private previews = new Map<string, Promise<Record<string, string | null>>>();

  /** `origin` is the server's own address, e.g. `http://127.0.0.1:4400`, for the comment screenshots. */
  constructor(
    root: string,
    origin: () => string,
    private readonly options: BoardAppOptions = { boards: () => [], citations: null, bibFiles: [] },
  ) {
    this.store = new BoardStore(root);
    this.token = this.store.ensureToken();
    this.runner = new Runner(this.store, this.store.board.python ?? process.env.TABULA_PYTHON ?? "python3", (page, card, state) => {
      this.emit({ type: "card-state", page, card, state: this.publicState(state) });
      if (!state.running && state.output && "html" in state.output) this.posters.refresh(page, card);
    });
    this.comments = new CommentStore(this.store, () => `${origin()}/${this.token}`);
    this.posters = new Posters(this.store, this.runner, this.comments, () => `${origin()}/${this.token}`);
    this.defineRoutes();
    for (const pageId of this.store.board.pages) for (const card of this.store.cardsOf(pageId)) this.runner.refresh(card);
    this.follow();
  }

  private publicState(state: CardState) {
    return { ...state, base: state.outputKey ? `/${this.token}/cache/${state.outputKey}/` : null };
  }

  /** The file a card shows and follows: a local embed or a text block's source. */
  private fileOf(card: Card): string | null {
    if (card.source) return card.source;
    if (card.embed && !isUrl(card.embed)) return card.embed;
    return null;
  }

  private cardView(card: Card) {
    const file = this.fileOf(card);
    const version = file && existsSync(file) ? Math.round(statSync(file).mtimeMs) : null;
    const words = card.source ? (existsSync(card.source) ? readFileSync(card.source, "utf8") : `(${card.source} is missing)`) : card.text;
    return { ...card, ...(words !== undefined ? { text: words } : {}), version, state: this.publicState(this.runner.state(card)) };
  }

  boardView() {
    const pages = [];
    for (const id of this.store.board.pages) {
      const page = this.store.page(id);
      const cards = [];
      for (const card of this.store.cardsOf(id)) cards.push(this.cardView(card));
      const state = this.threadState(id);
      pages.push({ ...page, ...(state ? { threads: state.threads, layout: { origin: state.origin, threads: state.layout.threads } } : {}), cards });
    }
    return { title: this.store.board.title, token: this.token, root: this.store.root, look: this.store.board.look ?? "cards", figureNumbers: this.store.board.figureNumbers ?? false, pages };
  }

  emit(event: Record<string, unknown>): void {
    this.events.emit(event);
  }

  /** Watch every file a card shows, so the card changes in the browser when the file does. */
  private follow(): void {
    const wanted = new Set<string>();
    for (const pageId of this.store.board.pages) for (const card of this.store.cardsOf(pageId)) {
      const file = this.fileOf(card);
      if (file) wanted.add(file);
    }
    for (const file of this.followed.keys())
      if (!wanted.has(file)) {
        unwatchFile(file);
        this.followed.delete(file);
      }
    for (const file of wanted) {
      if (this.followed.has(file)) continue;
      this.followed.set(file, 1);
      watchFile(file, { interval: 1500, persistent: false }, () => {
        for (const pageId of this.store.board.pages)
          for (const card of this.store.cardsOf(pageId))
            if (this.fileOf(card) === file) {
              this.emit({ type: "card", page: pageId, card: this.cardView(card), from: null });
              if (card.embed) this.posters.refresh(pageId, card.id);
            }
      });
    }
  }

  /** Refuse a link whose target is not on this board or another board of the server, and an embed or source file that does not exist. */
  private checkCard(card: Card): void {
    if (card.link !== undefined) {
      const problem = this.linkProblem(card);
      if (problem) throw new Refused(problem, `--link <${LINK_TARGETS}>`);
    }
    for (const file of [card.embed && !isUrl(card.embed) ? card.embed : null, card.source ?? null])
      if (file !== null && (!isAbsolute(file) || !existsSync(file) || !statSync(file).isFile()))
        throw new Refused(`${file} is neither a web address nor an existing file given by its absolute path`, "--url https://..., or --file <path to the file>");
  }

  private linkProblem(card: Card): string | null {
    const target = parseLink(card.link!, this.store.board.pages);
    if (!target) return `link ${JSON.stringify(card.link)} is none of the link forms`;
    if ("url" in target) return null;
    if (target.board === null) {
      if (!this.store.pages.has(target.page!)) return `link ${card.link}: no page ${target.page}`;
      if (target.card && !this.store.cards.get(target.page!)!.has(target.card) && !(target.page === card.page && target.card === card.id))
        return `link ${card.link}: page ${target.page} has no card ${target.card}`;
      return null;
    }
    if (target.board !== this.token && !this.options.boards().includes(target.board)) return `link ${card.link}: no board with token ${target.board} on this server`;
    return null;
  }

  /** Fill in a new card's place from `below`, `rightOf` or `stack`, else below every card of the page. */
  private place(pageId: string, fields: Record<string, unknown>): Record<string, unknown> {
    const { below, rightOf, gap, ...rest } = fields as { below?: string; rightOf?: string; gap?: number } & Record<string, unknown>;
    const space = typeof gap === "number" ? gap : GAP;
    const placed = { ...rest };
    if (typeof rest.button === "string") Object.assign(placed, { w: rest.w ?? 180, h: rest.h ?? 44, fixed: rest.fixed ?? true });
    if (typeof rest.text === "string") placed.h ??= 40;
    if (typeof rest.cite === "string") Object.assign(placed, { w: rest.w ?? 420, h: rest.h ?? 120 });
    const anchor = typeof below === "string" ? this.store.card(pageId, below) : typeof rightOf === "string" ? this.store.card(pageId, rightOf) : null;
    if (anchor && typeof below === "string") {
      placed.x ??= anchor.x;
      placed.y ??= anchor.y + footprint(anchor) + space;
      placed.w ??= anchor.w;
    } else if (anchor) {
      placed.x ??= anchor.x + anchor.w + space;
      placed.y ??= anchor.y;
      placed.w ??= anchor.w;
    } else if (typeof rest.stack === "string") {
      const members = this.stackMembers(pageId, rest.stack);
      const last = members[members.length - 1];
      if (last) {
        placed.x ??= members[0]!.x;
        placed.y ??= last.y + footprint(last) + (this.store.page(pageId).stacks?.[rest.stack]?.gap ?? GAP);
        placed.w ??= members[0]!.w;
      }
    }
    if (placed.x === undefined || placed.y === undefined) {
      const free = this.freeSpot(pageId);
      placed.x ??= free.x;
      placed.y ??= free.y;
    }
    placed.w ??= 400;
    placed.h ??= 200;
    return placed;
  }

  private stackMembers(pageId: string, name: string): Card[] {
    const members = this.store.cardsOf(pageId).filter((c) => c.stack === name);
    const order = this.store.page(pageId).stacks?.[name]?.cards ?? [];
    const rank = (card: Card) => (order.includes(card.id) ? order.indexOf(card.id) : Infinity);
    return members.sort((a, b) => (rank(a) === rank(b) ? a.y - b.y || a.x - b.x : rank(a) < rank(b) ? -1 : 1));
  }

  /** Keep a stack's order as stored, so moving its head card never puts members above their heading. */
  private keepStackOrder(pageId: string, name: string, ids: string[]): void {
    const stacks = this.store.page(pageId).stacks ?? {};
    const current = stacks[name];
    if (!current || current.cards?.join("\0") === ids.join("\0")) return;
    this.store.updatePage(pageId, { stacks: { ...stacks, [name]: { ...current, cards: ids } } });
  }

  /** Whether threads place this card: any card but a section, on a page that has threads. */
  private laidOut(card: Card): boolean {
    return !!this.store.page(card.page).threads?.length && !card.section;
  }

  /** The cards that move together inside a thread: a card's group, or the card alone. */
  private itemScope(card: Card): Card[] {
    const page = this.store.page(card.page);
    const name = groupOf(page, card.id);
    if (!name) return [card];
    const members: Card[] = [];
    for (const id of page.groups![name]!.cards) members.push(this.store.card(card.page, id));
    return members;
  }

  /** The threads as kept (every group and free card in one), where they start, and where each card, item and header goes. */
  private threadState(pageId: string): { threads: Thread[]; origin: { x: number; y: number }; layout: ThreadLayout; flow: Card[] } | null {
    const page = this.store.page(pageId);
    if (!page.threads?.length) return null;
    const cards = this.store.cardsOf(pageId);
    const flow = cards.filter((c) => !c.section).sort((a, b) => a.y - b.y || a.x - b.x);
    const sections = new Set<string>();
    for (const card of cards) if (card.section) sections.add(card.id);
    const threads = normaliseThreads(page.threads, page.groups ?? {}, flow.map((c) => c.id), sections);
    const origin = page.threadsAt ?? { x: flow.length ? Math.min(...flow.map((c) => c.x)) : 0, y: (flow.length ? Math.min(...flow.map((c) => c.y)) : 0) + HEADER_SPACE };
    const boxes: Record<string, { x: number; y: number; w: number; h: number }> = {};
    for (const card of flow) boxes[card.id] = { x: card.x, y: card.y, w: card.w, h: footprint(card) };
    return { threads, origin, layout: layoutThreads(threads, page.groups ?? {}, boxes, origin), flow };
  }

  /** Put every card of a threaded page where its thread and its place in it say; the cards that moved are returned. */
  private layoutThreads(pageId: string): Card[] {
    const state = this.threadState(pageId);
    if (!state) return [];
    const changed: Card[] = [];
    for (const card of state.flow) {
      const at = state.layout.cards[card.id];
      if (at && (Math.round(at.x) !== card.x || Math.round(at.y) !== card.y)) changed.push(this.store.updateCard(pageId, card.id, { x: Math.round(at.x), y: Math.round(at.y) }));
    }
    const page = this.store.page(pageId);
    if (JSON.stringify(state.threads) !== JSON.stringify(page.threads) || !page.threadsAt) this.store.updatePage(pageId, { threads: state.threads, threadsAt: state.origin });
    return changed;
  }

  /**
   * Move every card below `anchor` that shares some of its width, and the cards below those, by `delta`, so the gaps
   * between them stay as they were. On a shrink they move up only as far as no card they would meet allows. Sections
   * and the cards in `skip` stay.
   */
  private pushBelow(pageId: string, anchor: Card, bottomBefore: number, delta: number, skip: Set<string>, scope?: Card[]): Card[] {
    if (Math.abs(delta) < 1) return [];
    const others = (scope ?? this.store.cardsOf(pageId)).filter((c) => !skip.has(c.id) && !c.section);
    const moving: Card[] = [];
    const above: { card: Card; bottom: number }[] = [{ card: anchor, bottom: bottomBefore }];
    while (above.length) {
      const upper = above.shift()!;
      for (const other of others)
        if (!moving.includes(other) && sharesWidth(upper.card, other) && other.y >= upper.bottom - 1) {
          moving.push(other);
          above.push({ card: other, bottom: other.y + footprint(other) });
        }
    }
    let shift = delta;
    if (delta < 0) {
      const staying = others.filter((c) => !moving.includes(c));
      for (const card of moving) {
        for (const still of staying) if (sharesWidth(card, still) && still.y + footprint(still) <= card.y) shift = Math.max(shift, still.y + footprint(still) - card.y);
      }
    }
    const changed: Card[] = [];
    if (shift !== 0) for (const card of moving) changed.push(this.store.updateCard(pageId, card.id, { y: card.y + shift }));
    return changed;
  }

  /** Lay a stack out as a column from its top card down, and move what sits below the column by the change of its bottom. */
  private layoutStack(pageId: string, name: string): Card[] {
    const members = this.stackMembers(pageId, name);
    if (!members.length) return [];
    const gap = this.store.page(pageId).stacks?.[name]?.gap ?? GAP;
    this.keepStackOrder(pageId, name, members.map((m) => m.id));
    const top = members[0]!;
    const bottomBefore = Math.max(...members.map((m) => m.y + footprint(m)));
    const changed: Card[] = [];
    let y = top.y;
    for (const member of members) {
      if (member.x !== top.x || member.y !== y) changed.push(this.store.updateCard(pageId, member.id, { x: top.x, y }));
      y += footprint(member) + gap;
    }
    const bottomAfter = y - gap;
    const column = { ...top, w: Math.max(...members.map((m) => m.w)), h: bottomAfter - top.y };
    changed.push(...this.pushBelow(pageId, column, bottomBefore, bottomAfter - bottomBefore, new Set(members.map((m) => m.id))));
    return changed;
  }

  /** Give a card the height of its content and keep the page tidy around it. */
  private fitHeight(pageId: string, id: string, h: number): Card[] {
    const card = this.store.card(pageId, id);
    const height = Math.round(h);
    if (card.fixed || Math.abs(height - card.h) < 2) return [];
    const bottomBefore = card.y + footprint(card);
    const grown = this.store.updateCard(pageId, id, { h: height });
    if (this.laidOut(grown)) return [grown, ...this.pushBelow(pageId, grown, bottomBefore, footprint(grown) - (bottomBefore - grown.y), new Set([id]), this.itemScope(grown)), ...this.layoutThreads(pageId)];
    if (grown.stack) return [grown, ...this.layoutStack(pageId, grown.stack)];
    return [grown, ...this.pushBelow(pageId, grown, bottomBefore, footprint(grown) - (bottomBefore - grown.y), new Set([id]))];
  }

  /** What a user's drag of a card means beyond its own box: a stack card dragged out of its column leaves the stack, one dragged within it changes place; a section brings the cards inside it. */
  private afterMove(before: Card, card: Card): Card[] {
    const changed: Card[] = [];
    if (card.section) {
      const dx = card.x - before.x;
      const dy = card.y - before.y;
      if (dx || dy)
        for (const other of this.store.cardsOf(card.page))
          if (other.id !== card.id && !other.section && inside(other, before)) changed.push(this.store.updateCard(card.page, other.id, { x: other.x + dx, y: other.y + dy }));
      return changed;
    }
    if (!card.stack) return changed;
    const others = this.stackMembers(card.page, card.stack).filter((m) => m.id !== card.id);
    const column = others[0] ?? before;
    const centre = card.x + card.w / 2;
    if (others.length && (centre < column.x || centre > column.x + column.w)) {
      const left = this.store.updateCard(card.page, card.id, { stack: undefined });
      changed.push(left);
    }
    this.keepStackOrder(card.page, card.stack, [...others, card].sort((a, b) => a.y - b.y || a.x - b.x).map((m) => m.id));
    return [...changed, ...this.layoutStack(card.page, card.stack)];
  }

  /** The item a card belongs to in a thread layout: its group, or the card itself. */
  private itemOf(card: Card): string {
    return groupOf(this.store.page(card.page), card.id) ?? card.id;
  }

  /** Move every card of a group by the same offset, so the group's top-left corner lands on (x, y). */
  private moveGroup(pageId: string, name: string, x: number, y: number): Card[] {
    const group = this.store.page(pageId).groups?.[name];
    if (!group) throw new Refused(`page ${pageId} has no group ${name}`, "tabula outline  # lists the groups");
    const members = group.cards.map((id) => this.store.card(pageId, id));
    const dx = x - Math.min(...members.map((m) => m.x));
    const dy = y - Math.min(...members.map((m) => m.y));
    const moved: Card[] = [];
    for (const member of members) moved.push(this.store.updateCard(pageId, member.id, { x: member.x + dx, y: member.y + dy }));
    const stacks = new Set<string>();
    for (const member of moved) if (member.stack) stacks.add(member.stack);
    for (const stack of stacks) this.layoutStack(pageId, stack);
    return moved;
  }

  private refreshDependents(page: string, name: string): void {
    for (const card of this.store.cardsOf(page)) if (card.depends.includes(name)) this.runner.refresh(card);
  }

  private emitCards(page: string, cards: Card[]): void {
    const seen = new Set<string>();
    for (const card of cards.reverse()) {
      if (seen.has(card.id)) continue;
      seen.add(card.id);
      this.emit({ type: "card", page, card: this.cardView(this.store.card(page, card.id)), from: null });
    }
  }

  private addCard(page: string, body: Body): Card {
    const { id, script, ...raw } = body;
    const fields = this.place(page, raw);
    const name = text(id, "id", "tabula card add <id> ...");
    this.checkCard({ ...(fields as unknown as Card), id: name, page });
    this.store.addCard(page, name, fields, typeof script === "string" ? script : null);
    this.layoutThreads(page);
    const card = this.store.card(page, name);
    this.runner.refresh(card);
    if (card.stack) this.layoutStack(page, card.stack);
    this.follow();
    return card;
  }

  private patchCard(page: string, id: string, body: Body): { card: Card; moved: Card[] } {
    const { script, from, fit: _fit, ...patch } = body;
    const before = this.store.card(page, id);
    if (from === "cli" && this.laidOut(before) && ((typeof patch.x === "number" && patch.x !== before.x) || (typeof patch.y === "number" && patch.y !== before.y)))
      throw new Refused(`card ${id} is laid out by the threads of page ${page}, which own its place`, `tabula card set ${id} --thread <thread> [--after <group or card>] --page ${page}, or tabula group move <group> --thread <thread>`);
    const nulls: Record<string, undefined> = {};
    for (const [key, value] of Object.entries(patch)) if (value === null) nulls[key] = undefined;
    const merged = { ...before, ...patch, ...nulls } as Card;
    this.checkCard(merged);
    const card = this.store.updateCard(page, id, { ...patch, ...nulls }, typeof script === "string" ? script : undefined);
    if (typeof script === "string" || JSON.stringify(before.depends) !== JSON.stringify(card.depends)) this.runner.refresh(card);
    const moved: Card[] = [];
    const draggedBy = (card.x !== before.x || card.y !== before.y) && typeof from === "string" && from !== "cli";
    if (draggedBy) moved.push(...this.afterMove(before, card));
    else if (card.stack && card.stack !== before.stack) moved.push(...this.layoutStack(page, card.stack));
    if (before.stack && before.stack !== card.stack) moved.push(...this.layoutStack(page, before.stack));
    if (card.h !== before.h || card.collapsed !== before.collapsed) {
      if (this.laidOut(card)) moved.push(...this.pushBelow(page, card, before.y + footprint(before), footprint(card) - footprint(before) - (card.y - before.y), new Set([id]), this.itemScope(card)));
      else if (card.stack) moved.push(...this.layoutStack(page, card.stack));
      else moved.push(...this.pushBelow(page, card, before.y + footprint(before), footprint(card) - footprint(before) - (card.y - before.y), new Set([id])));
    }
    if (this.laidOut(card)) moved.push(...this.layoutThreads(page));
    this.follow();
    return { card: this.store.card(page, id), moved };
  }

  /** Apply a whole board plan in one call: pages, their variables, cards (made or changed), stacks, arrows and groups. With `prune`, cards a listed page holds but the plan does not go to the trash, and groups it does not list are dissolved. */
  private apply(plan: Body): Record<string, unknown> {
    const pages = Array.isArray(plan.pages) ? (plan.pages as Body[]) : null;
    if (!pages) throw new Refused("a plan is {\"pages\": [{\"id\", \"title\", \"variables\", \"stacks\", \"cards\": [...], \"arrows\": [...], \"groups\": [...], \"threads\": [...]}]}", "tabula apply --help");
    const made: string[] = [];
    const changed: string[] = [];
    const removed: string[] = [];
    const planned: string[] = [];
    for (const page of pages) {
      const pageId = text(page.id, "page id", "every page in a plan has an id");
      planned.push(pageId);
      if (!this.store.pages.has(pageId)) this.store.addPage(pageId, text(page.title ?? pageId, "page title", "a page title"));
    }
    this.store.orderPages(planned);
    for (const page of pages) {
      const pageId = page.id as string;
      if (typeof page.title === "string" && page.title !== this.store.page(pageId).title) this.store.setPageTitle(pageId, page.title);
      for (const [name, variable] of Object.entries((page.variables ?? {}) as Record<string, unknown>)) {
        if (!(name in this.store.page(pageId).variables)) this.store.addVariable(pageId, name, variable);
      }
      if (page.stacks && typeof page.stacks === "object") this.store.updatePage(pageId, { stacks: { ...(this.store.page(pageId).stacks ?? {}), ...(page.stacks as Page["stacks"]) } });
      const listed = new Set<string>();
      for (const raw of (page.cards ?? []) as Body[]) {
        const id = text(raw.id, "card id", "every card in a plan has an id");
        listed.add(id);
        if (this.store.cards.get(pageId)!.has(id)) {
          const { id: _id, below: _b, rightOf: _r, gap: _g, ...patch } = raw;
          this.patchCard(pageId, id, patch);
          changed.push(`${pageId}/${id}`);
        } else {
          this.addCard(pageId, raw);
          made.push(`${pageId}/${id}`);
        }
      }
      if (Array.isArray(page.arrows)) {
        const arrows: NonNullable<Page["arrows"]> = { ...(this.store.page(pageId).arrows ?? {}) };
        for (const raw of page.arrows as Body[]) {
          const from = text(raw.from, "arrow from", "an arrow is {from, to, label}");
          const to = text(raw.to, "arrow to", "an arrow is {from, to, label}");
          this.store.card(pageId, from);
          this.store.card(pageId, to);
          arrows[typeof raw.id === "string" ? raw.id : `${from}-to-${to}`] = { from, to, ...(typeof raw.label === "string" ? { label: raw.label } : {}) };
        }
        this.store.updatePage(pageId, { arrows });
      }
      const listedGroups = new Set<string>();
      for (const raw of Array.isArray(page.groups) ? (page.groups as Body[]) : []) {
        const name = text(raw.id, "group id", "a group in a plan is {id, cards: [...], title?}");
        const members = Array.isArray(raw.cards) ? raw.cards.map(String) : [];
        listedGroups.add(name);
        this.store.addGroup(pageId, name, members, typeof raw.title === "string" ? raw.title : undefined);
      }
      if (Array.isArray(page.threads)) {
        const listedThreads: Thread[] = [];
        for (const raw of page.threads as Body[]) {
          const threadId = text(raw.id, "thread id", "a thread in a plan is {id, title, groups: [group or card ids]}");
          const existing = (this.store.page(pageId).threads ?? []).find((t) => t.id === threadId);
          listedThreads.push({ id: threadId, title: typeof raw.title === "string" ? raw.title : (existing?.title ?? ""), groups: Array.isArray(raw.groups) ? raw.groups.map(String) : (existing?.groups ?? []) });
        }
        const unlisted = plan.prune === true ? [] : (this.store.page(pageId).threads ?? []).filter((t) => !listedThreads.some((l) => l.id === t.id));
        this.store.setThreads(pageId, [...listedThreads, ...unlisted]);
      }
      if (plan.prune === true) {
        for (const name of Object.keys(this.store.page(pageId).groups ?? {})) if (!listedGroups.has(name)) this.store.removeGroup(pageId, name);
        for (const card of this.store.cardsOf(pageId))
          if (!listed.has(card.id)) {
            this.runner.forget(card);
            this.store.removeCard(pageId, card.id);
            removed.push(`${pageId}/${card.id}`);
          }
      }
      for (const name of new Set(this.store.cardsOf(pageId).map((c) => c.stack).filter((s): s is string => !!s))) this.layoutStack(pageId, name);
      this.layoutThreads(pageId);
    }
    this.follow();
    this.emit({ type: "board" });
    return { made, changed, removed };
  }

  /** Every problem an agent should fix before showing the board: overlaps, cut-off content, broken links, failed cards, missing files, citations that do not resolve. */
  async check(): Promise<Problem[]> {
    const problems: Problem[] = [];
    for (const pageId of this.store.board.pages) {
      const cards = this.store.cardsOf(pageId);
      for (let i = 0; i < cards.length; i++)
        for (let j = i + 1; j < cards.length; j++) {
          const a = cards[i]!;
          const b = cards[j]!;
          if (a.section || b.section || !overlaps(a, b)) continue;
          if (this.laidOut(a) && this.itemOf(a) !== this.itemOf(b)) continue;
          problems.push({ kind: "overlap", page: pageId, card: a.id, message: `${a.id} and ${b.id} overlap`, fix: `tabula card set ${b.id} --below ${a.id} --page ${pageId}, or put both in a stack: tabula stack set <name> ${a.id},${b.id} --page ${pageId}` });
        }
      const screen = this.store.board.screen ?? SCREEN;
      for (const card of cards)
        if (card.x + card.w > screen.w || card.y + footprint(card) > screen.h)
          problems.push({ kind: "off-screen", page: pageId, card: card.id, message: `${card.id} reaches ${card.x + card.w} x ${card.y + footprint(card)}, past the ${screen.w} x ${screen.h} screen a page must fit`, fix: `move or shrink it (tabula card set ${card.id} --x --y --w --h --page ${pageId}), or put it on another page; the screen is "screen": {"w", "h"} in board.json` });
      for (const card of cards) {
        const content = this.overflow.get(`${pageId}/${card.id}`);
        if (content !== undefined && content > card.h + 2)
          problems.push({ kind: "cut-off", page: pageId, card: card.id, message: `${card.id} shows ${card.h} px of ${content} px of content`, fix: card.fixed ? `tabula card set ${card.id} --no-fixed --page ${pageId}, or --h ${Math.ceil(content)}` : `tabula card set ${card.id} --h ${Math.ceil(content)} --page ${pageId}` });
        if (card.link !== undefined) {
          const broken = this.linkProblem(card);
          if (broken) problems.push({ kind: "broken-link", page: pageId, card: card.id, message: broken, fix: `tabula card set ${card.id} --link <${LINK_TARGETS}> --page ${pageId}` });
        }
        const state = runs(card) ? this.runner.state(card) : null;
        if (state?.error) problems.push({ kind: "failed", page: pageId, card: card.id, message: state.error.split("\n")[0]!, fix: `fix ${join(this.store.cardDir(pageId, card.id), card.script)}, then tabula card run ${card.id} --page ${pageId}` });
        const texts = [card.text, card.title].filter((t): t is string => !!t);
        for (const words of texts)
          for (const name of fillValues(words, (ref) => { const [where, id] = ref.includes("/") ? ref.split("/") : [pageId, ref]; const other = this.store.cards.get(where!)?.get(id!); return other && runs(other) ? this.runner.state(other).values : undefined; }).missing)
            problems.push({ kind: "unresolved", page: pageId, card: card.id, message: `{{${name}}} names no value: card ${name.split(".")[0]} has not printed it`, fix: `print it from that card's script ("values": {"${name.split(".").slice(1).join(".")}": ...}), or fix the reference` });
        for (const input of state ? this.runner.changedInputs(card) : [])
          problems.push({ kind: "stale", page: pageId, card: card.id, message: `${input} changed since the card ran`, fix: `tabula card run ${card.id} --page ${pageId}` });
        const file = this.fileOf(card);
        if (file && !existsSync(file)) problems.push({ kind: "missing-file", page: pageId, card: card.id, message: `${file} is missing`, fix: `restore the file, or tabula card rm ${card.id} --page ${pageId}` });
        const keys = this.citationKeys(card);
        if (keys.length && this.options.citations) {
          const resolved = await this.options.citations.resolve(keys, this.bibFiles());
          for (const answer of Object.values(resolved))
            if (!answer.ok) problems.push({ kind: "citation", page: pageId, card: card.id, message: `${answer.key}: ${answer.error}`, fix: `cite it by DOI ([@doi:10...]) or add the key to ${join(this.store.root, "references.bib")}` });
        }
      }
    }
    return problems;
  }

  private bibFiles(): string[] {
    return [join(this.store.root, "references.bib"), ...this.options.bibFiles];
  }

  private citationKeys(card: Card): string[] {
    if (card.cite) return [card.cite];
    const words = card.source ? (existsSync(card.source) ? readFileSync(card.source, "utf8") : "") : card.text;
    return words ? citationsIn(words) : [];
  }

  /** Every card as a search entry: its title and its words (a text block's Markdown, a button's label, an HTML output's text, a paper's reference). */
  searchEntries(): SearchEntry[] {
    const entries: SearchEntry[] = [];
    for (const pageId of this.store.board.pages) {
      const page = this.store.page(pageId);
      for (const card of this.store.cardsOf(pageId)) {
        const parts: string[] = [card.text ?? "", card.button ?? "", card.cite ?? "", card.embed ? basename(card.embed) : "", card.link ?? ""];
        if (card.source && existsSync(card.source)) parts.push(readFileSync(card.source, "utf8"));
        const state = runs(card) ? this.runner.state(card) : null;
        if (state?.output && state.outputKey && "html" in state.output) {
          const file = join(this.runner.cacheDir(state.outputKey), state.output.html);
          if (existsSync(file)) parts.push(stripTags(readFileSync(file, "utf8")).slice(0, 20_000));
        }
        if (state?.output && "table" in state.output) parts.push(state.output.table.columns.join(" "), JSON.stringify(state.output.table.rows).slice(0, 5000));
        entries.push({ id: `${this.token}/${pageId}/${card.id}`, board: this.token, boardTitle: this.store.board.title, page: pageId, pageTitle: page.title, card: card.id, title: card.title || card.id, text: parts.join(" ") });
      }
    }
    return entries;
  }

  /** A plain outline of the board, one line per card: what an agent reads instead of the full JSON. */
  outline(): string {
    const lines = [`board ${this.token} "${this.store.board.title}"`];
    for (const pageId of this.store.board.pages) {
      const page = this.store.page(pageId);
      const variables = Object.entries(page.variables).map(([name, v]) => `${name}=${v.value}`);
      lines.push(`page ${pageId} "${page.title}"${variables.length ? `  variables ${variables.join(" ")}` : ""}`);
      const describe = (card: Card, indent: string) => {
        const kind = card.text !== undefined ? "text" : card.control ? "control" : card.embed ? "embed" : card.button ? "button" : card.section ? "section" : card.cite ? "paper" : "script";
        const state = runs(card) ? this.runner.state(card) : null;
        const status = state ? (state.running ? "running" : state.error ? "FAILED" : state.output ? "ok" : "waiting") : "";
        const extras = [card.stack ? `stack ${card.stack}` : "", groupOf(page, card.id) ? `group ${groupOf(page, card.id)}` : "", card.step ? `step ${card.step}` : "", card.link ? `link ${card.link}` : "", card.collapsed ? "collapsed" : "", card.fixed ? "fixed" : "", status];
        const label = (card.title || card.button || (card.source ? basename(card.source) : card.text?.split("\n")[0]) || card.cite || card.embed || "").slice(0, 60);
        return `${indent}${card.id.padEnd(18)} ${kind.padEnd(7)} ${`${card.x},${card.y} ${card.w}x${footprint(card)}`.padEnd(20)} ${extras.filter(Boolean).join("  ")}  "${label}"`;
      };
      const cards = this.store.cardsOf(pageId).sort((a, b) => a.y - b.y || a.x - b.x);
      const state = this.threadState(pageId);
      if (state) {
        for (const thread of state.threads) {
          lines.push(`  thread ${thread.id} "${thread.title}"`);
          for (const item of thread.groups) {
            const group = page.groups?.[item];
            if (group) {
              lines.push(`    group ${item}${group.title ? ` "${group.title}"` : ""}`);
              for (const id of group.cards) lines.push(describe(this.store.card(pageId, id), "      "));
            } else lines.push(describe(this.store.card(pageId, item), "    "));
          }
        }
        for (const card of cards) if (card.section) lines.push(describe(card, "  "));
      } else {
        for (const card of cards) lines.push(describe(card, "  "));
        for (const [id, members] of Object.entries(page.groups ?? {})) lines.push(`  group ${id}: ${members.cards.join(", ")}${members.title ? ` "${members.title}"` : ""}`);
      }
      for (const [id, arrow] of Object.entries(page.arrows ?? {})) lines.push(`  arrow ${id}: ${arrow.from} -> ${arrow.to}${arrow.label ? ` "${arrow.label}"` : ""}`);
    }
    return `${lines.join("\n")}\n`;
  }

  private defineRoutes(): void {
    this.routes.on("GET", "/api/board", () => this.boardView());
    this.routes.on("GET", "/api/outline", () => ({ outline: this.outline() }));
    this.routes.on("POST", "/api/search", (_p, body) => searchIn(this.searchEntries(), text(body.query, "query", 'tabula search "<words>"')));
    this.routes.on("GET", "/api/check", async () => this.check());
    this.routes.on("POST", "/api/apply", (_p, body) => this.apply(body));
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
    this.routes.on("POST", "/api/pages/([^/]+)/move", ([page], body) => {
      this.store.movePage(page!, typeof body.before === "string" ? body.before : null);
      this.emit({ type: "board" });
      return { pages: this.store.board.pages };
    });
    this.routes.on("GET", "/api/trace", () => {
      const cards: Record<string, unknown>[] = [];
      for (const pageId of this.store.board.pages)
        for (const card of this.store.cardsOf(pageId)) {
          if (!runs(card)) continue;
          const trace = this.runner.state(card).trace;
          const changed = this.runner.changedInputs(card);
          cards.push({ page: pageId, card: card.id, script: join(this.store.cardDir(pageId, card.id), card.script), ...(trace ?? { traced: false }), changed });
        }
      return cards;
    });
    this.routes.on("DELETE", "/api/pages/([^/]+)", ([page]) => {
      for (const card of this.store.cardsOf(page!)) this.runner.forget(card);
      const kept = this.store.removePage(page!);
      this.follow();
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
    this.routes.on("POST", "/api/pages/([^/]+)/stacks/([^/]+)", ([page, name], body) => {
      const ids = Array.isArray(body.cards) ? body.cards.map(String) : [];
      const gap = typeof body.gap === "number" ? body.gap : this.store.page(page!).stacks?.[name!]?.gap ?? GAP;
      const stacks = this.store.page(page!).stacks ?? {};
      this.store.updatePage(page!, { stacks: { ...stacks, [name!]: { ...stacks[name!], gap, ...(ids.length ? { cards: ids } : {}) } } });
      if (ids.length) {
        const first = this.store.card(page!, ids[0]!);
        let y = first.y;
        for (const id of ids) {
          const card = this.store.updateCard(page!, id, { stack: name, x: first.x, y });
          y += footprint(card) + gap;
        }
      }
      this.layoutStack(page!, name!);
      this.emit({ type: "board" });
      return { stack: name, cards: this.stackMembers(page!, name!).map((c) => c.id), gap };
    });
    this.routes.on("DELETE", "/api/pages/([^/]+)/stacks/([^/]+)", ([page, name]) => {
      for (const card of this.stackMembers(page!, name!)) this.store.updateCard(page!, card.id, { stack: undefined });
      const stacks = { ...(this.store.page(page!).stacks ?? {}) };
      delete stacks[name!];
      this.store.updatePage(page!, { stacks });
      this.emit({ type: "board" });
      return { removed: name };
    });
    this.routes.on("POST", "/api/pages/([^/]+)/arrange", ([page], body) => {
      const columns = Math.max(1, Math.round(Number(body.columns) || 3));
      const gap = typeof body.gap === "number" ? body.gap : GAP;
      const cards = (Array.isArray(body.cards) && body.cards.length ? body.cards.map((id) => this.store.card(page!, String(id))) : this.store.cardsOf(page!).filter((c) => !c.section)).sort((a, b) => a.y - b.y || a.x - b.x);
      if (!cards.length) return { columns: [] };
      const left = Math.min(...cards.map((c) => c.x));
      const top = Math.min(...cards.map((c) => c.y));
      const width = Math.max(...cards.map((c) => c.w));
      const prefix = typeof body.prefix === "string" ? body.prefix : "column";
      const heights: number[] = new Array(columns).fill(0);
      const stacks = { ...(this.store.page(page!).stacks ?? {}) };
      const names: string[] = [];
      for (let i = 0; i < columns; i++) {
        names.push(`${prefix}-${i + 1}`);
        stacks[names[i]!] = { gap };
      }
      this.store.updatePage(page!, { stacks });
      for (const card of cards) {
        const shortest = heights.indexOf(Math.min(...heights));
        this.store.updateCard(page!, card.id, { stack: names[shortest], x: left + shortest * (width + gap), y: top + heights[shortest]!, w: width });
        heights[shortest]! += footprint(card) + gap;
      }
      for (const name of names) this.layoutStack(page!, name);
      this.emit({ type: "board" });
      return { columns: names.map((name) => ({ stack: name, cards: this.stackMembers(page!, name).map((c) => c.id) })) };
    });
    this.routes.on("POST", "/api/pages/([^/]+)/groups", ([page], body) => {
      const cards = Array.isArray(body.cards) ? body.cards.map(String) : [];
      const taken = new Set(Object.keys(this.store.page(page!).groups ?? {}));
      let name = typeof body.id === "string" ? body.id : "";
      for (let n = 1; !name; n++) if (!taken.has(`group-${n}`)) name = `group-${n}`;
      const updated = this.store.addGroup(page!, name, cards, typeof body.title === "string" ? body.title : undefined);
      if (typeof body.thread === "string") this.store.placeItem(page!, name, body.thread, typeof body.after === "string" ? body.after : undefined);
      this.layoutThreads(page!);
      this.emit({ type: "board" });
      return { id: name, groups: updated.groups ?? {} };
    });
    this.routes.on("PUT", "/api/pages/([^/]+)/groups", ([page], body) => {
      const groups = (body.groups && typeof body.groups === "object" ? body.groups : {}) as Record<string, Group>;
      const updated = this.store.setGroups(page!, groups);
      this.layoutThreads(page!);
      this.emit({ type: "board" });
      return { groups: updated.groups ?? {} };
    });
    this.routes.on("DELETE", "/api/pages/([^/]+)/groups/([^/]+)", ([page, name]) => {
      const updated = this.store.removeGroup(page!, name!);
      this.layoutThreads(page!);
      this.emit({ type: "board" });
      return { removed: name, groups: updated.groups ?? {} };
    });
    this.routes.on("POST", "/api/pages/([^/]+)/groups/([^/]+)/move", ([page, name], body) => {
      if (typeof body.thread === "string") {
        if (!this.store.page(page!).groups?.[name!]) throw new Refused(`page ${page} has no group ${name}`, "tabula outline  # lists the groups");
        this.store.placeItem(page!, name!, body.thread, typeof body.after === "string" ? body.after : undefined);
        this.layoutThreads(page!);
        this.emit({ type: "board" });
        return { group: name, thread: body.thread };
      }
      const members = this.store.page(page!).groups?.[name!]?.cards ?? [];
      if (members.length && this.laidOut(this.store.card(page!, members[0]!)))
        throw new Refused(`group ${name} is laid out by the threads of page ${page}, which own its place`, `tabula group move ${name} --thread <thread> [--after <group or card>] --page ${page}`);
      if (typeof body.x !== "number" || typeof body.y !== "number") throw new Refused("a group move gives the top-left corner as x and y", `tabula group move ${name} --x X --y Y`);
      const moved = this.moveGroup(page!, name!, body.x, body.y);
      this.emit({ type: "board" });
      return { group: name, moved: moved.map((c) => ({ id: c.id, x: c.x, y: c.y })) };
    });
    this.routes.on("POST", "/api/pages/([^/]+)/threads", ([page], body) => {
      const id = text(body.id, "id", 'tabula thread add <id> --title "<title>"');
      this.store.addThread(page!, id, typeof body.title === "string" ? body.title : id, typeof body.after === "string" ? body.after : body.after === null ? null : undefined);
      this.layoutThreads(page!);
      this.emit({ type: "board" });
      return { thread: id, threads: this.store.page(page!).threads };
    });
    this.routes.on("PUT", "/api/pages/([^/]+)/threads", ([page], body) => {
      const threads = Array.isArray(body.threads) ? (body.threads as Thread[]) : [];
      this.store.setThreads(page!, threads);
      this.layoutThreads(page!);
      this.emit({ type: "board" });
      return { threads: this.store.page(page!).threads ?? [] };
    });
    this.routes.on("PATCH", "/api/pages/([^/]+)/threads/([^/]+)", ([page, id], body) => {
      this.store.setThreadTitle(page!, id!, text(body.title, "title", `tabula thread set ${id} --title "<title>"`));
      this.emit({ type: "board" });
      return { thread: id, threads: this.store.page(page!).threads };
    });
    this.routes.on("DELETE", "/api/pages/([^/]+)/threads/([^/]+)", ([page, id]) => {
      this.store.removeThread(page!, id!);
      this.layoutThreads(page!);
      this.emit({ type: "board" });
      return { removed: id, threads: this.store.page(page!).threads ?? [] };
    });
    this.routes.on("POST", "/api/pages/([^/]+)/threads/([^/]+)/move", ([page, id], body) => {
      this.store.moveThread(page!, id!, typeof body.after === "string" ? body.after : null);
      this.layoutThreads(page!);
      this.emit({ type: "board" });
      return { thread: id, threads: this.store.page(page!).threads };
    });
    this.routes.on("POST", "/api/pages/([^/]+)/items/([^/]+)/move", ([page, item], body) => {
      const thread = text(body.thread, "thread", `tabula card set ${item} --thread <thread>`);
      this.store.placeItem(page!, item!, thread, typeof body.after === "string" ? body.after : body.after === null ? null : undefined, typeof body.index === "number" ? body.index : undefined);
      this.layoutThreads(page!);
      this.emit({ type: "board" });
      return { item, threads: this.store.page(page!).threads };
    });
    this.routes.on("POST", "/api/pages/([^/]+)/arrows", ([page], body) => {
      const from = text(body.from, "from", "tabula arrow add <from card> <to card>");
      const to = text(body.to, "to", "tabula arrow add <from card> <to card>");
      this.store.card(page!, from);
      this.store.card(page!, to);
      const id = typeof body.id === "string" ? body.id : `${from}-to-${to}`;
      const arrows = { ...(this.store.page(page!).arrows ?? {}), [id]: { from, to, ...(typeof body.label === "string" ? { label: body.label } : {}) } };
      this.store.updatePage(page!, { arrows });
      this.emit({ type: "board" });
      return { id, ...arrows[id] };
    });
    this.routes.on("DELETE", "/api/pages/([^/]+)/arrows/([^/]+)", ([page, id]) => {
      const arrows = { ...(this.store.page(page!).arrows ?? {}) };
      if (!arrows[id!]) throw new Refused(`page ${page} has no arrow ${id}`, "tabula outline  # lists the arrows");
      delete arrows[id!];
      this.store.updatePage(page!, { arrows });
      this.emit({ type: "board" });
      return { removed: id };
    });
    this.routes.on("POST", "/api/pages/([^/]+)/cards", ([page], body) => {
      const card = this.addCard(page!, body);
      this.emit({ type: "board" });
      return this.cardView(card);
    });
    this.routes.on("PATCH", "/api/pages/([^/]+)/cards/([^/]+)", ([page, id], body) => {
      if (body.fit === true) {
        if (typeof body.h !== "number") throw new Refused("a fit gives the content's height as h", "PATCH {h, fit: true}");
        this.emitCards(page!, this.fitHeight(page!, id!, body.h));
        return this.cardView(this.store.card(page!, id!));
      }
      const { card, moved } = this.patchCard(page!, id!, body);
      this.emit({ type: "card", page, card: this.cardView(card), from: body.from ?? null });
      this.emitCards(page!, moved.filter((m) => m.id !== card.id));
      return this.cardView(card);
    });
    this.routes.on("POST", "/api/pages/([^/]+)/cards/([^/]+)/overflow", ([page, id], body) => {
      if (typeof body.content === "number") this.overflow.set(`${page}/${id}`, body.content);
      else this.overflow.delete(`${page}/${id}`);
      return { ok: true };
    });
    this.routes.on("DELETE", "/api/pages/([^/]+)/cards/([^/]+)", ([page, id]) => {
      const card = this.store.card(page!, id!);
      const kept = this.store.removeCard(page!, id!);
      this.runner.forget(card);
      if (card.stack) this.layoutStack(page!, card.stack);
      this.layoutThreads(page!);
      this.follow();
      this.emit({ type: "board" });
      return { removed: id, kept };
    });
    this.routes.on("GET", "/api/trash", () => this.store.trashed());
    this.routes.on("POST", "/api/trash/restore", (_p, body) => {
      const kept = typeof body.kept === "string" ? body.kept : this.store.trashed().find((t) => t.card === body.card && (!body.page || t.page === body.page))?.kept;
      if (!kept) throw new Refused(`nothing in the trash for ${String(body.card)}`, "tabula trash  # lists what can be restored");
      const card = this.store.restoreCard(kept);
      this.runner.refresh(card);
      if (card.stack) this.layoutStack(card.page, card.stack);
      this.layoutThreads(card.page);
      this.follow();
      this.emit({ type: "board" });
      return this.cardView(this.store.card(card.page, card.id));
    });
    this.routes.on("POST", "/api/pages/([^/]+)/cards/([^/]+)/run", ([page, id]) => {
      this.runner.refresh(this.store.card(page!, id!), true);
      return { queued: id };
    });
    this.routes.on("POST", "/api/citations", async (_p, body) => {
      if (!this.options.citations) throw new Refused("this server resolves no citations", "tabula serve again");
      const keys = Array.isArray(body.keys) ? body.keys.map(String).slice(0, 200) : [];
      return this.options.citations.resolve(keys, this.bibFiles());
    });
    this.routes.on("POST", "/api/refs", async (_p, body) => {
      if (!this.options.citations) throw new Refused("this server resolves no citations", "tabula serve again");
      const keys: string[] = [];
      for (const pageId of this.store.board.pages) for (const card of this.store.cardsOf(pageId)) for (const key of this.citationKeys(card)) if (!keys.includes(key)) keys.push(key);
      return { keys, text: await this.options.citations.export(keys, this.bibFiles(), body.format === "ris" ? "ris" : "bibtex") };
    });
    this.routes.on("POST", "/api/preview", (_p, body) => {
      const url = text(body.url, "url", "a web address");
      if (!isUrl(url)) throw new Refused(`${url} is not a web address`, "https://...");
      if (!this.previews.has(url))
        this.previews.set(
          url,
          ogs({ url, timeout: 8 })
            .then(({ result }) => ({
              title: result.ogTitle ?? result.twitterTitle ?? null,
              description: result.ogDescription ?? result.twitterDescription ?? null,
              image: result.ogImage?.[0]?.url ?? result.twitterImage?.[0]?.url ?? null,
              site: result.ogSiteName ?? new URL(url).hostname,
            }))
            .catch(() => ({ title: null, description: null, image: null, site: new URL(url).hostname })),
        );
      return this.previews.get(url)!;
    });
    this.routes.on("POST", "/api/settle", async (_p, body) => {
      const pages = typeof body.page === "string" ? [body.page] : [...this.store.board.pages];
      for (const pageId of pages) {
        this.store.page(pageId);
        if (!(await this.comments.settle(pageId))) throw new Refused("could not settle: Playwright's Chromium did not start", "bunx playwright install chromium");
      }
      return { settled: pages };
    });
    this.routes.on("POST", "/api/shot", async (_p, body) => {
      const page = text(body.page, "page", "--page <page>");
      let region = Array.isArray(body.region) ? (body.region as Region) : null;
      if (typeof body.card === "string") {
        const card = this.store.card(page, body.card);
        region = [card.x - 16, card.y - 16, card.w + 32, footprint(card) + 32];
      }
      const file = join(this.store.root, ".tabula", "shots", `${page}${typeof body.card === "string" ? `-${body.card}` : ""}.png`);
      mkdirSync(dirname(file), { recursive: true });
      const made = await this.comments.shot(page, region, file);
      if (!made) throw new Refused("no screenshot: Playwright's Chromium did not start", "bunx playwright install chromium");
      return { shot: file };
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

  /** Below every card on the page, at the left edge of the leftmost one: where a new card goes when no place is given. */
  private freeSpot(page: string): { x: number; y: number } {
    let left = Infinity;
    let bottom = -Infinity;
    for (const card of this.store.cardsOf(page)) {
      left = Math.min(left, card.x);
      bottom = Math.max(bottom, card.y + footprint(card));
    }
    return Number.isFinite(left) ? { x: left, y: bottom + 32 } : { x: 0, y: 0 };
  }

  /** A file dropped or pasted on the board: kept in the board's `files/` folder and shown as an embed where it was dropped. */
  private async upload(req: IncomingMessage, page: string, query: URLSearchParams): Promise<Card> {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const original = basename(query.get("name") || "file").replace(/[^\w.-]+/g, "-");
    const dir = join(this.store.root, "files");
    mkdirSync(dir, { recursive: true });
    const stem = original.slice(0, original.length - extname(original).length) || "file";
    let name = original;
    for (let n = 2; existsSync(join(dir, name)); n++) name = `${stem}-${n}${extname(original)}`;
    writeAtomic(join(dir, name), Buffer.concat(chunks));
    const taken = new Set(this.store.cardsOf(page).map((c) => c.id));
    const base = stem.toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "file";
    let id = base;
    for (let n = 2; taken.has(id); n++) id = `${base}-${n}`;
    const x = Number(query.get("x"));
    const y = Number(query.get("y"));
    const w = Number(query.get("w")) || 480;
    const pdf = extname(name).toLowerCase() === ".pdf";
    const at = Number.isFinite(x) && Number.isFinite(y) ? { x, y } : {};
    if ([".md", ".markdown"].includes(extname(name).toLowerCase())) {
      const notes = this.addCard(page, { id, text: "", source: join(dir, name), ...at, w, h: 40 });
      this.emit({ type: "board" });
      return notes;
    }
    const card = this.addCard(page, { id, title: original, embed: join(dir, name), ...(Number.isFinite(x) && Number.isFinite(y) ? { x, y } : {}), w, h: pdf ? Math.round(w * 1.3) + 28 : 240, ...(pdf ? { fixed: true } : {}) });
    this.emit({ type: "board" });
    return card;
  }

  /** Answer a request whose path, after `/<token>`, is `path`. */
  async handle(req: IncomingMessage, res: ServerResponse, path: string): Promise<boolean> {
    if (path === "/api/events") {
      this.events.listen(res);
      return true;
    }
    const upload = /^\/api\/pages\/([^/]+)\/upload$/.exec(path);
    if (upload && req.method === "POST") {
      try {
        const card = await this.upload(req, upload[1]!, new URL(req.url ?? "/", "http://127.0.0.1").searchParams);
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify(this.cardView(card)));
      } catch (error) {
        res.writeHead(400, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: (error as Error).message, fix: error instanceof Refused ? error.fix : "drop the file again" }));
      }
      return true;
    }
    const paper = /^\/api\/papers\/([0-9a-f]{64})\/paper\.pdf$/.exec(path);
    if (paper) {
      const file = this.options.citations?.pdfPath(paper[1]!);
      if (!file) return false;
      return (sendFile(res, dirname(file), basename(file)), true);
    }
    if (path.startsWith("/api/")) return this.routes.answer(req, res, path);
    const poster = /^\/posters\/([^/]+)\/([^/]+)\.png$/.exec(path);
    if (poster) {
      let file: string | null = null;
      try {
        file = await this.posters.ensure(poster[1]!, poster[2]!);
      } catch {
        file = null;
      }
      if (!file) return (notFound(res, path, req.method), true);
      return (sendFile(res, dirname(file), basename(file)), true);
    }
    if (path.startsWith("/cache/")) return (sendFrameFile(res, join(this.store.root, ".tabula", "cache"), path.slice("/cache/".length)), true);
    if (path.startsWith("/comments/")) return (sendFile(res, this.comments.dir(), path.slice("/comments/".length)), true);
    const embed = /^\/embed\/([^/]+)\/([^/]+)\/(.*)$/.exec(path);
    if (embed) {
      const file = this.store.card(embed[1]!, embed[2]!).embed;
      if (!file || isUrl(file)) return false;
      const wanted = embed[3] || basename(file);
      return (sendFrameFile(res, dirname(file), wanted), true);
    }
    return false;
  }

  async close(): Promise<void> {
    for (const file of this.followed.keys()) unwatchFile(file);
    this.events.close();
    await this.comments.close();
  }
}
