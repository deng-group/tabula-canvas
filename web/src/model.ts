/**
 * What the browser knows of the board, held in tldraw signals so every card and bar redraws when it changes, and the
 * calls that change it on the server.
 */
import { atom } from "tldraw";

export type Variable = { type: "number"; min: number; max: number; step: number; value: number } | { type: "choice"; options: string[]; value: string };

import type { ChartSpec } from "./Chart";

export type CardOutput = { image: string } | { html: string } | { table: { columns: string[]; rows: (string | number | null)[][] } } | { chart: ChartSpec };

export interface CardState {
  running: boolean;
  output: CardOutput | null;
  error: string | null;
  base: string | null;
  seconds: number | null;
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
  state: CardState;
}

export interface Page {
  id: string;
  title: string;
  variables: Record<string, Variable>;
  cards: Card[];
}

export interface Board {
  title: string;
  pages: Page[];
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

export const cardKey = (page: string, card: string) => `${page}/${card}`;

async function call(method: string, path: string, body?: unknown): Promise<unknown> {
  const res = await fetch(path.startsWith("/api/") ? BASE + path : path, { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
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

export const saveCard = (page: string, card: string, patch: Partial<Pick<Card, "x" | "y" | "w" | "h" | "title" | "text">>) =>
  call("PATCH", `/api/pages/${page}/cards/${card}`, { ...patch, from: TAB });

export const saveVariable = (page: string, name: string, value: number | string) => call("PUT", `/api/pages/${page}/variables/${name}`, { value, from: TAB });

export const addTextCard = (page: string, id: string, x: number, y: number, text: string) =>
  call("POST", `/api/pages/${page}/cards`, { id, x, y, w: 260, h: 90, text });

export function addControl(page: string, name: string, at: { x: number; y: number }) {
  const taken = new Set(board.get()?.pages.find((p) => p.id === page)?.cards.map((c) => c.id) ?? []);
  let id = `control-${name}`;
  for (let n = 2; taken.has(id); n++) id = `control-${name}-${n}`;
  return call("POST", `/api/pages/${page}/cards`, { id, control: name, x: Math.round(at.x - 210), y: Math.round(at.y - 32), w: 420, h: 64 });
}

export const deletePage = (id: string) => call("DELETE", `/api/pages/${id}`);

export const deleteCard = (page: string, card: string) => call("DELETE", `/api/pages/${page}/cards/${card}`);

export const addPage = (id: string, title: string) => call("POST", "/api/pages", { id, title });

export const renamePage = (id: string, title: string) => call("PATCH", `/api/pages/${id}`, { title });

export const addComment = (page: string, region: [number, number, number, number] | null, text: string, nonce: string, cards?: string[]) =>
  call("POST", "/api/comments", { page, region, text, nonce, cards }) as Promise<BoardComment>;

export const moveComment = (id: string, change: { status?: CommentStatus; rank?: number }) => call("PATCH", `/api/comments/${id}`, change);

export const replyComment = (id: string, text: string) => call("POST", `/api/comments/${id}/messages`, { text });

export const resolveComment = (id: string) => call("POST", `/api/comments/${id}/resolve`, {});

export function setValue(page: string, name: string, value: number | string): void {
  const all = values.get();
  values.set({ ...all, [page]: { ...all[page], [name]: value } });
}
