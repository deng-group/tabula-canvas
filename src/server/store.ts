/**
 * The board on disk. One file per page and per card, so two agents editing two cards never write the same file;
 * every write goes to a temporary name and is renamed into place, so a reader never sees half a file.
 */
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  boardFile,
  cardFile,
  ID,
  pageFile,
  parseRecord,
  Refused,
  runs,
  undeclared,
  variable as variableSchema,
  withValue,
  type BoardFile,
  type Card,
  type CardFile,
  type Group,
  type Page,
  type Thread,
  type PageFile,
  type Variable,
} from "../core/board.js";
import { DEFAULT_GRID, type Grid } from "../core/grid.js";
import { reflowThreads, slotOf, withItemAt, withThreadAt } from "../core/layout.js";

export function writeAtomic(path: string, text: string | Uint8Array): void {
  const temporary = `${path}.${process.pid}.tmp`;
  writeFileSync(temporary, text);
  renameSync(temporary, path);
}

function readJson(path: string): unknown {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    throw new Refused(`${path}: ${(error as Error).message}`, `fix the JSON in ${path}`);
  }
}

function checkId(kind: string, id: string): void {
  if (!ID.test(id)) throw new Refused(`${kind} id ${JSON.stringify(id)} is not lowercase letters, digits, _ or -`, `choose an id like ${kind}-1`);
}

/** The groups without the given cards; a group left with fewer than two cards dissolves. */
function withoutCards(groups: Record<string, Group>, cardIds: string[]): Record<string, Group> {
  const kept: Record<string, Group> = {};
  for (const [name, group] of Object.entries(groups)) {
    const members: string[] = [];
    for (const id of group.cards) if (!cardIds.includes(id)) members.push(id);
    if (members.length >= 2) kept[name] = { ...group, cards: members };
  }
  return kept;
}

export class BoardStore {
  board: BoardFile;
  pages = new Map<string, Page>();
  cards = new Map<string, Map<string, Card>>();

  constructor(readonly root: string) {
    const boardPath = join(root, "board.json");
    if (!existsSync(boardPath)) throw new Refused(`${root} has no board.json`, `tabula new ${root} --title "<title>"`);
    this.board = parseRecord(boardFile, readJson(boardPath), boardPath, `fix ${boardPath}`);
    for (const pageId of this.board.pages) this.loadPage(pageId);
  }

  static create(root: string, title: string, python?: string, grid: Grid = DEFAULT_GRID): void {
    if (existsSync(join(root, "board.json"))) throw new Refused(`${root} already holds a board`, `tabula serve ${root}`);
    if (!title.trim()) throw new Refused("a board needs a title", 'tabula new <dir> --title "<title>"');
    mkdirSync(join(root, "pages"), { recursive: true });
    const file: BoardFile = { title: title.trim(), pages: [], token: randomBytes(4).toString("hex"), ...(python ? { python } : {}), grid };
    writeAtomic(join(root, "board.json"), `${JSON.stringify(file, null, 2)}\n`);
  }

  /** The board's token, made and written once for a board that has none. */
  ensureToken(): string {
    if (!this.board.token) {
      this.board.token = randomBytes(4).toString("hex");
      this.writeBoard();
    }
    return this.board.token;
  }

  setArchived(archived: boolean): void {
    if (archived) this.board.archived = true;
    else delete this.board.archived;
    this.writeBoard();
  }

  setTitle(title: string): void {
    if (!title.trim()) throw new Refused("a board title cannot be empty", 'tabula board set --title "<title>"');
    this.board.title = title.trim();
    this.writeBoard();
  }

  /** The board's look and whether its figure captions are numbered; an absent field is left as it is. */
  setLook(look: "cards" | "paper" | undefined, figureNumbers: boolean | undefined): void {
    if (look !== undefined) this.board.look = look;
    if (figureNumbers !== undefined) this.board.figureNumbers = figureNumbers;
    this.writeBoard();
  }

  setGrid(grid: Grid): void {
    this.board.grid = grid;
    this.writeBoard();
  }

  /** Take a page off the board. Its folder moves to `.tabula/trash/`, so nothing is lost; the path is returned. */
  removePage(pageId: string): string {
    this.page(pageId);
    const trash = join(this.root, ".tabula", "trash");
    mkdirSync(trash, { recursive: true });
    const kept = join(trash, `${pageId}-${new Date().toISOString().replace(/[:.]/g, "-")}`);
    renameSync(this.pageDir(pageId), kept);
    this.pages.delete(pageId);
    this.cards.delete(pageId);
    this.board.pages = this.board.pages.filter((p) => p !== pageId);
    this.writeBoard();
    return kept;
  }

  /** Put a page before another one, or last when `before` is null. */
  movePage(pageId: string, before: string | null): void {
    this.page(pageId);
    if (before !== null) this.page(before);
    if (before === pageId) return;
    const order = this.board.pages.filter((p) => p !== pageId);
    order.splice(before === null ? order.length : order.indexOf(before), 0, pageId);
    this.board.pages = order;
    this.writeBoard();
  }

  /** Give the listed pages the order they are listed in, in the places they already hold among the board's pages. */
  orderPages(listed: string[]): void {
    const wanted = listed.filter((p, i) => this.pages.has(p) && listed.indexOf(p) === i);
    const places: number[] = [];
    this.board.pages.forEach((p, i) => {
      if (wanted.includes(p)) places.push(i);
    });
    const order = [...this.board.pages];
    places.forEach((place, i) => (order[place] = wanted[i]!));
    if (order.join("\0") === this.board.pages.join("\0")) return;
    this.board.pages = order;
    this.writeBoard();
  }

  pageDir(page: string): string {
    return join(this.root, "pages", page);
  }

  cardDir(page: string, card: string): string {
    return join(this.pageDir(page), "cards", card);
  }

  private loadPage(pageId: string): void {
    const path = join(this.pageDir(pageId), "page.json");
    const page = parseRecord(pageFile, readJson(path), path, `fix ${path}`);
    this.pages.set(pageId, { id: pageId, ...page });
    const cards = new Map<string, Card>();
    const cardsDir = join(this.pageDir(pageId), "cards");
    const names = existsSync(cardsDir) ? readdirSync(cardsDir).sort() : [];
    for (const name of names) {
      const cardPath = join(cardsDir, name, "card.json");
      if (!existsSync(cardPath)) continue;
      const card = parseRecord(cardFile, readJson(cardPath), cardPath, `fix ${cardPath}`);
      const missing = undeclared(card, page);
      if (missing.length) throw new Refused(`${cardPath} uses ${missing.join(", ")}, which page ${pageId} does not declare`, `tabula var add ${missing[0]} --page ${pageId} ...`);
      cards.set(name, { id: name, page: pageId, ...card });
    }
    this.cards.set(pageId, cards);
  }

  page(pageId: string): Page {
    const page = this.pages.get(pageId);
    if (!page) throw new Refused(`no page ${pageId}; pages are ${this.board.pages.join(", ") || "none yet"}`, `tabula page add ${pageId} --title "<title>"`);
    return page;
  }

  card(pageId: string, cardId: string): Card {
    const card = this.cards.get(this.page(pageId).id)?.get(cardId);
    if (!card) throw new Refused(`page ${pageId} has no card ${cardId}`, `tabula card add ${cardId} --page ${pageId} --script <file.py> --x 0 --y 0 --w 400 --h 300`);
    return card;
  }

  cardsOf(pageId: string): Card[] {
    return [...(this.cards.get(this.page(pageId).id)?.values() ?? [])];
  }

  writeBoard(): void {
    writeAtomic(join(this.root, "board.json"), `${JSON.stringify(this.board, null, 2)}\n`);
  }

  private writePage(page: Page): void {
    const { id, ...file } = page;
    writeAtomic(join(this.pageDir(id), "page.json"), `${JSON.stringify(file, null, 2)}\n`);
  }

  private writeCard(card: Card): void {
    const { id, page, ...file } = card;
    writeAtomic(join(this.cardDir(page, id), "card.json"), `${JSON.stringify(file, null, 2)}\n`);
  }

  addPage(pageId: string, title: string): Page {
    checkId("page", pageId);
    if (this.pages.has(pageId)) throw new Refused(`page ${pageId} exists`, `tabula page set ${pageId} --title "<title>"`);
    const page: Page = { id: pageId, ...parseRecord(pageFile, { title, variables: {} }, `page ${pageId}`, "give the page a title") };
    mkdirSync(join(this.pageDir(pageId), "cards"), { recursive: true });
    this.writePage(page);
    this.pages.set(pageId, page);
    this.cards.set(pageId, new Map());
    this.board.pages.push(pageId);
    this.writeBoard();
    return page;
  }

  setPageTitle(pageId: string, title: string): Page {
    const page = this.page(pageId);
    if (!title.trim()) throw new Refused("a page title cannot be empty", `tabula page set ${pageId} --title "<title>"`);
    page.title = title;
    this.writePage(page);
    return page;
  }

  addVariable(pageId: string, name: string, raw: unknown): Page {
    const page = this.page(pageId);
    checkId("variable", name);
    if (name in page.variables) throw new Refused(`page ${pageId} already has variable ${name}`, `tabula var set ${name} <value> --page ${pageId}`);
    page.variables[name] = parseRecord(variableSchema, raw, `variable ${name}`, "tabula var add --help");
    this.writePage(page);
    return page;
  }

  setVariable(pageId: string, name: string, value: string | number): Variable {
    const page = this.page(pageId);
    const current = page.variables[name];
    if (!current) throw new Refused(`page ${pageId} has no variable ${name}; it has ${Object.keys(page.variables).join(", ") || "none"}`, `tabula var add ${name} --page ${pageId} ...`);
    page.variables[name] = withValue(current, value, name);
    this.writePage(page);
    return page.variables[name];
  }

  addCard(pageId: string, cardId: string, raw: unknown, script: string | null): Card {
    const page = this.page(pageId);
    checkId("card", cardId);
    if (this.cards.get(pageId)!.has(cardId)) throw new Refused(`page ${pageId} already has card ${cardId}`, `tabula card set ${cardId} --page ${pageId} ...`);
    const file = parseRecord(cardFile, raw, `card ${cardId}`, "tabula card add --help");
    this.checkNames(file, page, cardId);
    const card: Card = { id: cardId, page: pageId, ...file };
    if (runs(card) && script === null)
      throw new Refused(
        `card ${cardId} needs a script, text for a text block, a variable for a control, an address or file to embed, or a button label`,
        `tabula card add ${cardId} --script <file.py> ..., tabula text add ${cardId} --text "<words>" ..., tabula control add ${cardId} --var <name> ..., tabula embed add ${cardId} --url <address> ..., or tabula button add ${cardId} --label <words> --link <target> ...`,
      );
    mkdirSync(this.cardDir(pageId, cardId), { recursive: true });
    if (script !== null) writeAtomic(join(this.cardDir(pageId, cardId), card.script), script);
    this.writeCard(card);
    this.cards.get(pageId)!.set(cardId, card);
    return card;
  }

  updateCard(pageId: string, cardId: string, patch: Partial<CardFile>, script?: string): Card {
    const current = this.card(pageId, cardId);
    const { id, page, ...file } = current;
    const next = parseRecord(cardFile, { ...file, ...patch }, `card ${cardId}`, "tabula card set --help");
    this.checkNames(next, this.page(pageId), cardId);
    const card: Card = { id, page, ...next };
    if (script !== undefined) writeAtomic(join(this.cardDir(pageId, cardId), card.script), script);
    this.writeCard(card);
    this.cards.get(pageId)!.set(cardId, card);
    return card;
  }

  /** Take a card off its page. Its folder moves to `.tabula/trash/cards/`, so `restoreCard` can bring it back; the name kept there is returned. */
  removeCard(pageId: string, cardId: string): string {
    this.card(pageId, cardId);
    const trash = join(this.root, ".tabula", "trash", "cards");
    mkdirSync(trash, { recursive: true });
    const kept = `${pageId}__${cardId}__${new Date().toISOString().replace(/[:.]/g, "-")}`;
    renameSync(this.cardDir(pageId, cardId), join(trash, kept));
    this.cards.get(pageId)!.delete(cardId);
    const page = this.page(pageId);
    if (page.arrows) {
      for (const [id, arrow] of Object.entries(page.arrows)) if (arrow.from === cardId || arrow.to === cardId) delete page.arrows[id];
    }
    if (page.groups) {
      const groups = withoutCards(page.groups, [cardId]);
      if (page.threads) page.threads = reflowThreads(page.threads, page.groups, groups);
      page.groups = groups;
    }
    if (page.threads) page.threads = page.threads.map((t) => ({ ...t, groups: t.groups.filter((g) => g !== cardId) }));
    this.writePage(page);
    return kept;
  }

  /** The cards in the trash, newest first: the name kept there, its page and its id. */
  trashed(): { kept: string; page: string; card: string }[] {
    const trash = join(this.root, ".tabula", "trash", "cards");
    const found: { kept: string; page: string; card: string }[] = [];
    if (!existsSync(trash)) return found;
    for (const kept of readdirSync(trash).sort().reverse()) {
      const [page, card] = kept.split("__");
      if (page && card) found.push({ kept, page, card });
    }
    return found;
  }

  /** Put a trashed card back on its page, where it was. */
  restoreCard(kept: string): Card {
    const entry = this.trashed().find((t) => t.kept === kept);
    if (!entry) throw new Refused(`nothing in the trash is called ${kept}`, "tabula trash  # lists what can be restored");
    this.page(entry.page);
    if (this.cards.get(entry.page)!.has(entry.card)) throw new Refused(`page ${entry.page} has a card ${entry.card} again`, `tabula card rm ${entry.card} --page ${entry.page}, then restore`);
    renameSync(join(this.root, ".tabula", "trash", "cards", kept), this.cardDir(entry.page, entry.card));
    const path = join(this.cardDir(entry.page, entry.card), "card.json");
    const card: Card = { id: entry.card, page: entry.page, ...parseRecord(cardFile, readJson(path), path, `fix ${path}`) };
    this.cards.get(entry.page)!.set(entry.card, card);
    return card;
  }

  /** Put the cards in one group named `name`, taking them out of the groups they were in; a group left with fewer than two cards dissolves. */
  addGroup(pageId: string, name: string, cardIds: string[], title?: string): Page {
    checkId("group", name);
    const members = [...new Set(cardIds)];
    if (members.length < 2) throw new Refused(`a group holds at least two cards; got ${members.length}`, `tabula group add ${name} <card,card,...> --page ${pageId}`);
    for (const id of members) this.card(pageId, id);
    const existing = this.page(pageId).groups ?? {};
    const others = { ...existing };
    delete others[name];
    const kept = withoutCards(others, members);
    const made: Group = { cards: members, ...(title ? { title } : {}) };
    const groups: Record<string, Group> = {};
    for (const key of name in existing ? Object.keys(existing) : [...Object.keys(kept), name]) {
      if (key === name) groups[key] = made;
      else if (kept[key]) groups[key] = kept[key]!;
    }
    return this.updatePage(pageId, { groups });
  }

  /** Dissolve a group; its cards stay. */
  removeGroup(pageId: string, name: string): Page {
    const groups = { ...(this.page(pageId).groups ?? {}) };
    if (!groups[name]) throw new Refused(`page ${pageId} has no group ${name}`, "tabula outline  # lists the groups");
    delete groups[name];
    return this.updatePage(pageId, { groups });
  }

  /** Replace every group of a page at once (what undo and redo of a grouping do); the groups must hold existing cards, each in one group only. */
  setGroups(pageId: string, groups: Record<string, Group>): Page {
    const seen = new Set<string>();
    for (const [name, group] of Object.entries(groups)) {
      checkId("group", name);
      if (group.cards.length < 2) throw new Refused(`group ${name} holds fewer than two cards`, `tabula group add ${name} <card,card,...> --page ${pageId}`);
      for (const id of group.cards) {
        this.card(pageId, id);
        if (seen.has(id)) throw new Refused(`card ${id} is in two groups`, "a card is in at most one group");
        seen.add(id);
      }
    }
    return this.updatePage(pageId, { groups });
  }

  /** Add a thread after another thread (the first when `after` is null, the last when it is undefined). */
  addThread(pageId: string, id: string, title: string, after?: string | null): Page {
    checkId("thread", id);
    const page = this.page(pageId);
    const threads = [...(page.threads ?? [])];
    if (threads.some((t) => t.id === id)) throw new Refused(`page ${pageId} has a thread ${id}`, `tabula thread set ${id} --title "<title>" --page ${pageId}`);
    const at = after === undefined ? threads.length : after === null ? 0 : this.threadIndex(pageId, after) + 1;
    threads.splice(at, 0, { id, title, groups: [] });
    return this.updatePage(pageId, { threads });
  }

  private threadIndex(pageId: string, id: string): number {
    const found = (this.page(pageId).threads ?? []).findIndex((t) => t.id === id);
    if (found < 0) throw new Refused(`page ${pageId} has no thread ${id}; threads are ${(this.page(pageId).threads ?? []).map((t) => t.id).join(", ") || "none yet"}`, `tabula thread add ${id} --title "<title>" --page ${pageId}`);
    return found;
  }

  setThreadTitle(pageId: string, id: string, title: string): Page {
    const threads = [...(this.page(pageId).threads ?? [])];
    const at = this.threadIndex(pageId, id);
    threads[at] = { ...threads[at]!, title };
    return this.updatePage(pageId, { threads });
  }

  /** Take a thread away: its items go to the thread before it (the one after it when it is the first); the last thread's removal leaves the page unthreaded. */
  removeThread(pageId: string, id: string): Page {
    const threads = [...(this.page(pageId).threads ?? [])];
    const at = this.threadIndex(pageId, id);
    const [gone] = threads.splice(at, 1);
    const heir = threads[at - 1] ?? threads[at];
    if (heir) heir.groups = [...heir.groups, ...gone!.groups];
    return this.updatePage(pageId, { threads });
  }

  /** Move a thread after another one, or first when `after` is null. */
  moveThread(pageId: string, id: string, after: string | null): Page {
    const threads = this.page(pageId).threads ?? [];
    this.threadIndex(pageId, id);
    const rest = threads.filter((t) => t.id !== id);
    const at = after === null ? 0 : rest.findIndex((t) => t.id === after) + 1;
    if (after !== null && at === 0) this.threadIndex(pageId, after);
    return this.updatePage(pageId, { threads: withThreadAt(threads, id, at) });
  }

  /** Put an item (a group, or a card in no group) in a thread, after another item of it or last. */
  placeItem(pageId: string, item: string, thread: string, after?: string | null, index?: number): Page {
    const page = this.page(pageId);
    if (!page.groups?.[item]) this.card(pageId, item);
    const threads = page.threads ?? [];
    const threadAt = this.threadIndex(pageId, thread);
    if (index !== undefined) return this.updatePage(pageId, { threads: withItemAt(threads, item, threadAt, index) });
    if (after === null) index = 0;
    else if (after !== undefined) {
      const rest = withItemAt(threads, item, threadAt)[threadAt]!.groups;
      const found = rest.indexOf(after);
      if (found < 0) throw new Refused(`thread ${thread} has no item ${after}`, "tabula outline  # lists each thread's groups and cards");
      index = found + 1;
    }
    return this.updatePage(pageId, { threads: withItemAt(threads, item, threadAt, index) });
  }

  /** Where an item stands now: its thread's index and its index there. */
  itemSlot(pageId: string, item: string): { thread: number; index: number } | null {
    return slotOf(this.page(pageId).threads ?? [], item);
  }

  /** Replace the threads (what a plan and undo do); items must name groups or cards of the page. */
  setThreads(pageId: string, threads: Thread[]): Page {
    const page = this.page(pageId);
    const seen = new Set<string>();
    for (const thread of threads) {
      checkId("thread", thread.id);
      if (seen.has(thread.id)) throw new Refused(`thread ${thread.id} is listed twice`, "give each thread one id");
      seen.add(thread.id);
      for (const item of thread.groups) {
        if (!page.groups?.[item]) this.card(pageId, item);
      }
    }
    return this.updatePage(pageId, { threads });
  }

  /** Change a page's arrows, stacks, groups or threads. */
  updatePage(pageId: string, patch: Partial<Pick<Page, "arrows" | "stacks" | "groups" | "threads" | "threadsAt">>): Page {
    const page = this.page(pageId);
    if ("groups" in patch && page.threads) page.threads = reflowThreads(page.threads, page.groups ?? {}, patch.groups ?? {});
    Object.assign(page, patch);
    if (page.threads && !page.threads.length) {
      delete page.threads;
      delete page.threadsAt;
    }
    if (page.groups && !Object.keys(page.groups).length) delete page.groups;
    this.writePage(page);
    return page;
  }

  scriptOf(card: Card): Uint8Array {
    return readFileSync(join(this.cardDir(card.page, card.id), card.script));
  }

  private checkNames(card: CardFile, page: PageFile & { id?: string }, cardId: string): void {
    const missing = undeclared(card, page);
    if (missing.length) throw new Refused(`card ${cardId} uses ${missing.join(", ")}, which the page does not declare`, `tabula var add ${missing[0]} ...`);
  }
}
