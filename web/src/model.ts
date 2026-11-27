/**
 * What the browser knows of the board, held in tldraw signals so every card and bar redraws when it changes, and the
 * calls that change it on the server.
 */
import { atom, type TLPageId, type TLShapeId } from "tldraw";
import type { Grid } from "../../src/core/grid";

export type Variable = { type: "number"; min: number; max: number; step: number; value: number } | { type: "choice"; options: string[]; value: string };

import type { ChartSpec } from "./Chart";

export type CardOutput = { image: string } | { html: string } | { table: { columns: string[]; rows: (string | number | null)[][] } } | { chart: ChartSpec };

export interface CardState {
  running: boolean;
  output: CardOutput | null;
  error: string | null;
  base: string | null;
  seconds: number | null;
  run?: number;
  values?: Record<string, string | number>;
}

export interface Card {
  id: string;
  page: string;
  title: string;
  x: number;
  y: number;
  w: number;
  h: number;
  depends: string[];
  bind: string[];
  text?: string;
  control?: string;
  embed?: string;
  button?: string;
  link?: string;
  collapsed?: boolean;
  fixed?: boolean;
  section?: boolean;
  cite?: string;
  source?: string;
  /** A code block's language: the text shows highlighted instead of as Markdown. */
  code?: string;
  step?: number;
  stack?: string;
  /** "user": put where it is by the user's hand, so it may overlap others. */
  placed?: "user";
  /** When the file the card shows last changed (ms), so its frame reloads then and only then. */
  version?: number | null;
  state: CardState;
}

export interface Arrow {
  from: string;
  to: string;
  label?: string;
}

export interface Group {
  cards: string[];
  title?: string;
}

export interface Thread {
  id: string;
  title: string;
  groups: string[];
}

export interface ThreadBox {
  id: string;
  title: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface Page {
  id: string;
  title: string;
  variables: Record<string, Variable>;
  arrows?: Record<string, Arrow>;
  groups?: Record<string, Group>;
  threads?: Thread[];
  /** Where the server's thread layout puts each thread's header, and where the first thread starts. */
  layout?: { origin: { x: number; y: number }; threads: ThreadBox[] };
  cards: Card[];
}

export interface Board {
  title: string;
  pages: Page[];
  look?: "cards" | "paper";
  figureNumbers?: boolean;
  /** The page grid a drag or resize snaps to (src/core/grid.ts); null on a board placed freely. */
  grid?: Grid | null;
}

const isFigure = (card: Card) => card.text === undefined && card.control === undefined && card.button === undefined && !card.section;

/** The figure number of a card when the board numbers its captions: figure cards in page order, then top to bottom, left to right. */
export function figureNumber(current: Board | null, page: string, id: string): number | null {
  if (!current?.figureNumbers) return null;
  let number = 0;
  for (const p of current.pages) {
    const figures = p.cards.filter(isFigure).sort((a, b) => a.y - b.y || a.x - b.x);
    for (const card of figures) {
      number += 1;
      if (p.id === page && card.id === id) return number;
    }
  }
  return null;
}

export interface CommentMessage {
  author: string;
  at: string;
  text: string;
  shot?: string;
}

export type CommentStatus = "open" | "answered" | "held" | "resolved";

export interface BoardComment {
  id: string;
  page: string;
  region: [number, number, number, number] | null;
  cards: string[];
  thread: CommentMessage[];
  status: CommentStatus;
  rank?: number;
  createdAt: string;
  updatedAt: string;
}

export const rankOf = (comment: BoardComment) => comment.rank ?? Date.parse(comment.createdAt);

const PARTS = location.pathname.split("/");
const isToken = (part: string | undefined) => /^[0-9a-f]{8}$/.test(part ?? "");

/** On the read-only address, `/<secret>/<token>/`, the server answers only GET, so nothing here offers a change. */
export const READ_ONLY = !isToken(PARTS[1]) && isToken(PARTS[2]);

/** What goes before every server path: the secret on the read-only address, nothing otherwise. */
export const PREFIX = READ_ONLY ? `/${PARTS[1]}` : "";

/** The board this page shows, `/<token>/`; null on the workspace's home page. */
export const TOKEN = isToken(PARTS[1]) ? PARTS[1]! : READ_ONLY ? PARTS[2]! : null;

/** Where this board's API, cache and comment files are. */
export const BASE = TOKEN ? `${PREFIX}/${TOKEN}` : "";

/** Which browser tab sent a change, so its own echo from the server is not applied twice. */
export const TAB = Math.random().toString(36).slice(2);

export const board = atom<Board | null>("board", null);
export const cardStates = atom<Record<string, CardState>>("cardStates", {});
export const values = atom<Record<string, Record<string, number | string>>>("values", {});
export const comments = atom<BoardComment[]>("comments", []);
export type Tool = "select" | "hand" | "text" | "comment";
export const tool = atom<Tool>("tool", "select");
export const problem = atom<string | null>("problem", null);
/** The comment opened in the panel: the only one whose box the canvas draws. */
export const openComment = atom<string | null>("openComment", null);
/** The card the user clicked into: it keeps the wheel and the pinch until the pointer leaves it or Escape is pressed. */
export const activeCard = atom<string | null>("activeCard", null);
/** Where the pointer is on the page, for waking a card's frame as the pointer comes near it. */
export const pointerAt = atom<{ x: number; y: number } | null>("pointerAt", null);
/** Whether every card of a page is kept warm (its frame live), by page id, as the right panel's settings set it; a page not listed is not warm, the default. Remembered per browser. */
const WARM_KEY = `tabula.warm.${TOKEN ?? "home"}`;
function storedWarm(): Record<string, boolean> {
  try {
    return JSON.parse(localStorage.getItem(WARM_KEY) ?? "{}") as Record<string, boolean>;
  } catch {
    return {};
  }
}
const warmPages = atom<Record<string, boolean>>("warmPages", storedWarm());
export const warmsAll = (page: string) => warmPages.get()[page] ?? false;
export function setWarmAll(page: string, on: boolean): void {
  const next = { ...warmPages.get(), [page]: on };
  warmPages.set(next);
  try {
    localStorage.setItem(WARM_KEY, JSON.stringify(next));
  } catch {
    return;
  }
}

/** Which gestures a smart card (a drawing in an HTML card: a cavitas viewer, a WebGL plot) keeps for itself instead of passing to the board; remembered per browser. */
export interface SmartGestures {
  wheel: boolean;
  right: boolean;
}
const GESTURES_KEY = "tabula.smart-gestures";
function storedGestures(): SmartGestures {
  try {
    return { wheel: true, right: true, ...(JSON.parse(localStorage.getItem(GESTURES_KEY) ?? "{}") as Partial<SmartGestures>) };
  } catch {
    return { wheel: true, right: true };
  }
}
export const smartGestures = atom<SmartGestures>("smartGestures", storedGestures());
export function setSmartGesture(gesture: keyof SmartGestures, kept: boolean): void {
  const next = { ...smartGestures.get(), [gesture]: kept };
  smartGestures.set(next);
  try {
    localStorage.setItem(GESTURES_KEY, JSON.stringify(next));
  } catch {
    return;
  }
}
const WRAP_KEY = "tabula.code.wrap";
/** Whether code cards wrap a line wider than the card (on unless switched off in the settings, remembered per browser). */
export const wrapsCode = atom<boolean>("wrapsCode", localStorage.getItem(WRAP_KEY) !== "off");
export function setWrapCode(wrap: boolean): void {
  wrapsCode.set(wrap);
  try {
    localStorage.setItem(WRAP_KEY, wrap ? "on" : "off");
  } catch {
    return;
  }
}
/** When the board last took a wheel event (performance.now()): a wheel gesture that began on the board stays the board's while it lasts. */
export const boardWheel = { at: 0 };
/** The collapsed cards whose popout is open. */
export const openPopouts = atom<string[]>("openPopouts", []);
export const searching = atom<boolean>("searching", false);
/** The group the user has entered by double-clicking one of its cards: its members are selected one at a time until Escape or a click outside. */
export const enteredGroup = atom<{ page: string; id: string } | null>("enteredGroup", null);

/** The name of the group a card is in, if any. */
export function groupOfCard(page: string, card: string): string | undefined {
  const groups = board.get()?.pages.find((p) => p.id === page)?.groups ?? {};
  for (const [name, group] of Object.entries(groups)) if (group.cards.includes(card)) return name;
  return undefined;
}

const VIEW_ONLY_KEY = `tabula.viewOnly.${TOKEN}`;
function storedViewOnly(): boolean {
  try {
    return localStorage.getItem(VIEW_ONLY_KEY) === "on";
  } catch {
    return false;
  }
}
/** The right panel's Read only switch: the canvas takes no edits and the tool row is hidden, remembered per board in this browser. */
export const viewOnly = atom<boolean>("viewOnly", storedViewOnly());
export function setViewOnly(on: boolean): void {
  try {
    localStorage.setItem(VIEW_ONLY_KEY, on ? "on" : "off");
  } catch {
    // the switch still holds for this tab
  }
  viewOnly.set(on);
}
/** The transient confirmation pill at the foot of the window ("Copied <link>"). */
export const notice = atom<{ id: number; text: string } | null>("notice", null);

let noticeSeq = 0;

/** Put text on the clipboard; on a plain-http host (VS Code port forwarding) the async API is missing, so fall back to execCommand. */
export async function copyText(text: string): Promise<void> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return;
    }
  } catch {
    // fall through to the execCommand path
  }
  const area = document.createElement("textarea");
  area.value = text;
  area.setAttribute("readonly", "");
  area.style.position = "fixed";
  area.style.opacity = "0";
  document.body.appendChild(area);
  area.select();
  document.execCommand("copy");
  area.remove();
}

/** One short line to paste into a prompt: the `<board id>/<page id>` link target, the titles, both ids, and the command that reads the page. */
export function pageReference(pageId: string): string {
  const current = board.get();
  const pageTitle = current?.pages.find((p) => p.id === pageId)?.title ?? pageId;
  return `tabula page ${TOKEN}/${pageId}: "${pageTitle}" on the board "${current?.title ?? TOKEN}" (board id ${TOKEN}, page id ${pageId}). Read it: tabula outline --page ${pageId}`;
}

/** Copy the page's reference sentence and confirm it with the pill. */
export function copyPageReference(pageId: string): void {
  void copyText(pageReference(pageId));
  say(`Copied a reference to the tabula page "${board.get()?.pages.find((p) => p.id === pageId)?.title ?? pageId}"`);
}

/** Raise the transient confirmation pill; the newest copy replaces the last. */
export function say(text: string): void {
  notice.set({ id: ++noticeSeq, text });
}

export const cardKey = (page: string, card: string) => `${page}/${card}`;

async function call(method: string, path: string, body?: unknown): Promise<unknown> {
  const url = path.startsWith("/api/") ? BASE + path : path.startsWith("/workspace/") ? path.slice("/workspace".length) : path;
  const res = await fetch(url, { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  const answer = (await res.json()) as { error?: string; fix?: string };
  if (!res.ok) {
    problem.set(`${answer.error}${answer.fix ? ` (${answer.fix})` : ""}`);
    throw new Error(answer.error);
  }
  return answer;
}

export async function loadBoard(): Promise<Board> {
  const loaded = (await call("GET", "/api/board")) as Board;
  const states: Record<string, CardState> = {};
  const held: Record<string, Record<string, number | string>> = {};
  for (const page of loaded.pages) {
    held[page.id] = {};
    for (const [name, variable] of Object.entries(page.variables)) held[page.id]![name] = variable.value;
    for (const card of page.cards) states[cardKey(page.id, card.id)] = card.state;
  }
  cardStates.set(states);
  values.set(held);
  board.set(loaded);
  return loaded;
}

export async function loadComments(): Promise<void> {
  comments.set((await call("GET", "/api/comments")) as BoardComment[]);
}

export const saveCard = (page: string, card: string, patch: Partial<Pick<Card, "x" | "y" | "w" | "h" | "title" | "text">> & Record<string, unknown>) =>
  call("PATCH", `/api/pages/${page}/cards/${card}`, { ...patch, from: TAB });

export const fitCard = (page: string, card: string, h: number) => call("PATCH", `/api/pages/${page}/cards/${card}`, { h, fit: true });

export const reportOverflow = (page: string, card: string, content: number | null) => call("POST", `/api/pages/${page}/cards/${card}/overflow`, { content });

export const restoreCard = (kept: string) => call("POST", "/api/trash/restore", { kept });

export const stackCards = (page: string, name: string, cards: string[]) => call("POST", `/api/pages/${page}/stacks/${name}`, { cards });

export const arrangeCards = (page: string, cards: string[], columns: number) => call("POST", `/api/pages/${page}/arrange`, { cards, columns, prefix: `column-${Date.now().toString(36)}` });

export const saveGroup = (page: string, id: string, cards: string[], title?: string) =>
  call("POST", `/api/pages/${page}/groups`, { id, cards, ...(title ? { title } : {}) }) as Promise<{ id: string; groups: Record<string, Group> }>;

export const replaceGroups = (page: string, groups: Record<string, Group>) => call("PUT", `/api/pages/${page}/groups`, { groups });

export const moveItem = (page: string, item: string, thread: string, index: number) => call("POST", `/api/pages/${page}/items/${item}/move`, { thread, index });

export const moveThread = (page: string, thread: string, after: string | null) => call("POST", `/api/pages/${page}/threads/${thread}/move`, { after });

export const addArrow = (page: string, from: string, to: string) => call("POST", `/api/pages/${page}/arrows`, { from, to });

export const removeArrow = (page: string, id: string) => call("DELETE", `/api/pages/${page}/arrows/${id}`);

export interface SearchHit {
  id: string;
  board: string;
  boardTitle: string;
  page: string;
  pageTitle: string;
  card: string;
  title: string;
  snippet: string;
}

/** Every board of the workspace; on the read-only address, this board alone. */
export const searchCards = (query: string) => call("POST", READ_ONLY ? "/api/search" : "/workspace/api/search", { query }) as Promise<SearchHit[]>;

export interface Citation {
  key: string;
  ok: boolean;
  short?: string;
  reference?: string;
  title?: string;
  doi?: string;
  url?: string;
  pdf?: string;
  error?: string;
}

const citationCache = new Map<string, Promise<Citation>>();

/** Each key resolved once per tab: the server looks it up (and keeps it) on first use. */
export function citations(keys: string[]): Promise<Record<string, Citation>> {
  const missing = keys.filter((key) => !citationCache.has(key));
  if (missing.length) {
    const asked = call("POST", "/api/citations", { keys: missing }).catch(() => ({})) as Promise<Record<string, Citation>>;
    for (const key of missing) citationCache.set(key, asked.then((all) => all[key] ?? { key, ok: false, error: "the server gave no answer" }));
  }
  return Promise.all(keys.map(async (key) => [key, await citationCache.get(key)!] as const)).then((pairs) => Object.fromEntries(pairs));
}

export interface Preview {
  title: string | null;
  description: string | null;
  image: string | null;
  site: string;
}

export const preview = (url: string) => call("POST", "/api/preview", { url }) as Promise<Preview>;

export async function uploadFile(page: string, file: File, at: { x: number; y: number }): Promise<void> {
  const res = await fetch(`${BASE}/api/pages/${page}/upload?name=${encodeURIComponent(file.name)}&x=${Math.round(at.x)}&y=${Math.round(at.y)}`, { method: "POST", body: file });
  if (!res.ok) problem.set(((await res.json()) as { error: string }).error);
}

export const saveVariable = (page: string, name: string, value: number | string) => call("PUT", `/api/pages/${page}/variables/${name}`, { value, from: TAB });

export const addTextCard = (page: string, id: string, x: number, y: number, text: string) =>
  call("POST", `/api/pages/${page}/cards`, { id, x, y, w: 260, h: 90, text, from: TAB });

export function addControl(page: string, name: string, at: { x: number; y: number }) {
  const taken = new Set(board.get()?.pages.find((p) => p.id === page)?.cards.map((c) => c.id) ?? []);
  let id = `control-${name}`;
  for (let n = 2; taken.has(id); n++) id = `control-${name}-${n}`;
  return call("POST", `/api/pages/${page}/cards`, { id, control: name, x: Math.round(at.x - 210), y: Math.round(at.y - 32), w: 420, h: 64, from: TAB });
}

export const deletePage = (id: string) => call("DELETE", `/api/pages/${id}`);

export const deleteCard = (page: string, card: string) => call("DELETE", `/api/pages/${page}/cards/${card}`) as Promise<{ removed: string; kept: string }>;

export const addCard = (page: string, fields: Record<string, unknown>) => call("POST", `/api/pages/${page}/cards`, fields) as Promise<Card>;

export const addPage = (id: string, title: string) => call("POST", "/api/pages", { id, title });

export const renamePage = (id: string, title: string) => call("PATCH", `/api/pages/${id}`, { title });

export const renameBoard = (title: string) => call("PATCH", `/workspace/api/boards/${TOKEN}`, { title });

export const movePage = (id: string, before: string | null) => call("POST", `/api/pages/${id}/move`, { before });

/** Show a comment at once, as sent by the user, and send it; the server's copy replaces it, and a refused send takes it away again. */
export async function addComment(page: string, region: [number, number, number, number] | null, text: string, nonce: string, cards?: string[]): Promise<void> {
  const now = new Date().toISOString();
  const shown: BoardComment = {
    id: `sending-${nonce}`,
    page,
    region,
    cards: cards ?? [],
    thread: [{ author: "user", at: now, text }],
    status: "open",
    createdAt: now,
    updatedAt: now,
  };
  comments.set([...comments.get(), shown]);
  try {
    const saved = (await call("POST", "/api/comments", { page, region, text, nonce, cards })) as BoardComment;
    const others = comments.get().filter((comment) => comment.id !== shown.id && comment.id !== saved.id);
    comments.set([...others, saved]);
  } catch {
    comments.set(comments.get().filter((comment) => comment.id !== shown.id));
  }
}

export const moveComment = (id: string, change: { status?: CommentStatus; rank?: number }) => call("PATCH", `/api/comments/${id}`, change);

/** Show a reply at once, as sent by the user, and send it; a refused send takes it away again. */
export async function replyComment(id: string, text: string): Promise<void> {
  const message = { author: "user", at: new Date().toISOString(), text };
  const withMessage = (comment: BoardComment): BoardComment => ({ ...comment, thread: [...comment.thread, message], status: "open", updatedAt: message.at });
  comments.set(comments.get().map((comment) => (comment.id === id ? withMessage(comment) : comment)));
  try {
    const saved = (await call("POST", `/api/comments/${id}/messages`, { text })) as BoardComment;
    comments.set(comments.get().map((comment) => (comment.id === id ? saved : comment)));
  } catch {
    comments.set(comments.get().map((comment) => (comment.id === id ? { ...comment, thread: comment.thread.filter((m) => m !== message) } : comment)));
  }
}

export const resolveComment = (id: string) => call("POST", `/api/comments/${id}/resolve`, {});

export function setValue(page: string, name: string, value: number | string): void {
  const all = values.get();
  values.set({ ...all, [page]: { ...all[page], [name]: value } });
}

export const pageIdOf = (page: string) => `page:${page}` as TLPageId;
export const shapeIdOf = (page: string, card: string) => `shape:${page}__${card}` as TLShapeId;
export const arrowIdOf = (page: string, arrow: string) => `shape:${page}__arrow__${arrow}` as TLShapeId;
export const threadIdOf = (page: string, thread: string) => `shape:${page}__thread__${thread}` as TLShapeId;
