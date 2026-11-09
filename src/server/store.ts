/**
 * The board on disk. One file per page and per card, so two agents editing two cards never write the same file;
 * every write goes to a temporary name and is renamed into place, so a reader never sees half a file.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  boardFile,
  cardFile,
  ID,
  pageFile,
  parseRecord,
  Refused,
  undeclared,
  variable as variableSchema,
  withValue,
  type BoardFile,
  type Card,
  type CardFile,
  type Page,
  type PageFile,
  type Variable,
} from "../core/board.js";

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

  static create(root: string, title: string): void {
    if (existsSync(join(root, "board.json"))) throw new Refused(`${root} already holds a board`, `tabula serve ${root}`);
    mkdirSync(join(root, "pages"), { recursive: true });
    writeAtomic(join(root, "board.json"), `${JSON.stringify({ title, pages: [] }, null, 2)}\n`);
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

  private writeBoard(): void {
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
    if (card.text === undefined && card.control === undefined && script === null)
      throw new Refused(`card ${cardId} needs a script, text for a text block, or a variable for a control`, `tabula card add ${cardId} --script <file.py> ..., tabula text add ${cardId} --text "<words>" ..., or tabula control add ${cardId} --var <name> ...`);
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

  removeCard(pageId: string, cardId: string): void {
    this.card(pageId, cardId);
    rmSync(this.cardDir(pageId, cardId), { recursive: true, force: true });
    this.cards.get(pageId)!.delete(cardId);
  }

  scriptOf(card: Card): Uint8Array {
    return readFileSync(join(this.cardDir(card.page, card.id), card.script));
  }

  private checkNames(card: CardFile, page: PageFile & { id?: string }, cardId: string): void {
    const missing = undeclared(card, page);
    if (missing.length) throw new Refused(`card ${cardId} uses ${missing.join(", ")}, which the page does not declare`, `tabula var add ${missing[0]} ...`);
  }
}
