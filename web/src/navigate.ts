/**
 * Going places: a link or a button goes to a card or page of this board (the camera moves and the address follows, so
 * Back returns), to another board of the workspace (the browser goes there), or to a web address (a new tab).
 */
import type { Editor } from "tldraw";
import { parseLink } from "../../src/core/refs";
import { board, BASE, cardKey, pageIdOf, PREFIX, problem, shapeIdOf, TOKEN } from "./model";

const ZOOM_MS = 220;

/** The address of a card or page of this board: what the browser shows and what "Copy link" copies. */
export function addressOf(page: string, card?: string | null): string {
  const query = new URLSearchParams({ page, ...(card ? { card } : {}) });
  return `${location.origin}${BASE}/?${query}`;
}

/** Show a page of this board and, given one, a card on it, fitted with a margin. */
export function goTo(editor: Editor, page: string, card: string | null, remember = true): void {
  if (!board.get()?.pages.some((p) => p.id === page)) return void problem.set(`this board has no page ${page}`);
  if (remember) history.pushState({ page, card }, "", `?${new URLSearchParams({ page, ...(card ? { card } : {}) })}`);
  editor.setCurrentPage(pageIdOf(page));
  const bounds = card ? editor.getShapePageBounds(shapeIdOf(page, card)) : editor.getCurrentPageBounds();
  if (!bounds) return void (card && problem.set(`page ${page} has no card ${card}`));
  editor.zoomToBounds(bounds, { inset: 96, animation: { duration: ZOOM_MS }, targetZoom: 1 });
  if (card) flash(cardKey(page, card));
}

/** Mark the card a jump landed on for a moment, so the eye finds it. */
function flash(key: string): void {
  const [page, card] = key.split("/");
  const element = document.querySelector(`[data-shape-id="${shapeIdOf(page!, card!)}"]`);
  element?.classList.add("landed");
  setTimeout(() => element?.classList.remove("landed"), 1200);
}

/** Follow a link written on a card of `fromPage`. */
export function followLink(editor: Editor, link: string): void {
  const pages = board.get()?.pages.map((p) => p.id) ?? [];
  const target = parseLink(link, pages);
  if (!target) return void problem.set(`the link ${link} goes nowhere`);
  if ("url" in target) {
    const url = new URL(target.url);
    const same = url.origin === location.origin && /^\/([0-9a-f]{8})\//.exec(url.pathname);
    if (same && same[1] === TOKEN) return goTo(editor, url.searchParams.get("page") ?? pages[0]!, url.searchParams.get("card"));
    if (same) return void location.assign(url.href);
    return void window.open(target.url, "_blank", "noopener");
  }
  if (target.board === null || target.board === TOKEN) return goTo(editor, target.page ?? pages[0]!, target.card);
  const query = new URLSearchParams({ ...(target.page ? { page: target.page } : {}), ...(target.card ? { card: target.card } : {}) });
  location.assign(`${PREFIX}/${target.board}/${query.size ? `?${query}` : ""}`);
}
