/**
 * The board in tldraw. Each board page is a tldraw page and each card a card shape; moving or resizing a card writes
 * it back to the server, and the server's events move it here, one card at a time, so an update never reloads the
 * board. Arrows between cards are tldraw arrows bound to both cards. Nothing else lives on the canvas: tldraw's own
 * tools and menus are hidden, and any other shape is removed as soon as it appears.
 *
 * The address names the page and the card in view (`?page=&card=`), so a link lands there and Back returns; the view
 * (page and camera) is kept for the tab, so a reload comes back to it. A file dropped or pasted on the board becomes a
 * card where it fell; a pasted address becomes an embed, a pasted DOI a paper, pasted words a text block.
 */
import { useEffect, useState } from "react";
import { Tldraw, toRichText, useEditor, useValue, type Editor, type TLGridProps, type TLShapeId } from "tldraw";
import "tldraw/tldraw.css";
import { CARD, CardShapeUtil, COLLAPSED_H, freeId, type CardShape } from "./CardShape";
import { CommentLayer } from "./Comments";
import {
  activeCard,
  addCard,
  boardWheel,
  pointerAt,
  arrowIdOf,
  BASE,
  board,
  cardKey,
  cardStates,
  loadBoard,
  loadComments,
  notice,
  pageIdOf,
  problem,
  READ_ONLY,
  viewOnly,
  saveCard,
  setValue,
  shapeIdOf,
  TAB,
  threadIdOf,
  TOKEN,
  uploadFile,
  type Board,
  type Card,
} from "./model";
import { goTo } from "./navigate";
import { Panel } from "./Panel";
import { Rail } from "./Rail";
import { SearchDialog } from "./Search";
import { fitCards, TextPlacer, Toolbar } from "./Toolbar";
import { keepGroupsSelected } from "./groups";
import { SelectedOnlyIndicatorOverlayUtil } from "./indicators";
import { asServer, unlocked } from "./remote";
import { startThreadDrag, wholeItemSelected } from "./threads";
import { THREAD, ThreadShapeUtil, type ThreadShape } from "./ThreadShape";
import { pushUndo, together, type Step } from "./undo";

export { pageIdOf, shapeIdOf };

function InFront() {
  return (
    <>
      <CommentLayer />
      <TextPlacer />
    </>
  );
}

/** The transient "Copied <link>" pill at the foot of the window, up for two seconds, taking no pointer events. */
function Notice() {
  const seen = useValue(notice);
  const [shown, setShown] = useState<{ id: number; text: string } | null>(null);
  useEffect(() => {
    if (!seen) return;
    setShown(seen);
    const timer = setTimeout(() => setShown(null), 2000);
    return () => clearTimeout(timer);
  }, [seen]);
  if (!shown) return null;
  return (
    <div className="notice" role="status">
      {shown.text}
    </div>
  );
}

const shapeUtils = [CardShapeUtil, ThreadShapeUtil];
const overlayUtils = [SelectedOnlyIndicatorOverlayUtil];

/** tldraw's unlicensed watermark button carries a native title tooltip; the board has no native tooltips, so strip it. */
function stripTldrawTitles(editor: Editor): () => void {
  const strip = () => {
    for (const el of editor.getContainer().querySelectorAll<HTMLElement>('[data-testid="tl-watermark-unlicensed"] button[title]')) el.removeAttribute("title");
  };
  strip();
  const observer = new MutationObserver(strip);
  observer.observe(editor.getContainer(), { subtree: true, childList: true, attributes: true, attributeFilter: ["title"] });
  return () => observer.disconnect();
}

export const boardPageOf = (editor: Editor) => editor.getCurrentPageId().slice("page:".length);

const query = new URLSearchParams(location.search);
export const SHOT_PAGE = query.get("shot");
const SHOT_REGION = query.get("region")?.split(",").map(Number) ?? null;
const VIEW_KEY = `tabula.view.${TOKEN}`;

/** Make tldraw's pages, cards and arrows match the board, without recording any of it as the user's change. */
function mirror(editor: Editor, loaded: Board): void {
  unlocked(editor, () => mirrorUnlocked(editor, loaded));
  applyBoardGrid(editor, loaded.grid);
}

/** The board's columns, drawn faintly only while a card is moved or resized, in place of tldraw's dot grid. */
function GridGuides({ x, z }: TLGridProps) {
  const editor = useEditor();
  const grid = useValue("grid", () => board.get()?.grid ?? null, []);
  const dragging = useValue("dragging", () => editor.isInAny("select.translating", "select.resizing"), [editor]);
  if (!grid || !dragging) return null;
  const width = editor.getViewportScreenBounds().w;
  const pitch = grid.column + grid.gutter;
  const first = Math.floor((-x - grid.margin) / pitch) - 1;
  const last = Math.ceil((width / z - x - grid.margin) / pitch) + 1;
  const bands = [];
  for (let k = first; k <= last; k++) bands.push(<rect key={k} x={(grid.margin + k * pitch + x) * z} y={0} width={grid.column * z} height="100%" />);
  return (
    <svg className="tl-grid grid-guides" aria-hidden="true">
      {bands}
    </svg>
  );
}

function mirrorUnlocked(editor: Editor, loaded: Board): void {
  editor.run(
    () => {
      for (const page of loaded.pages) {
        if (!editor.getPage(pageIdOf(page.id))) editor.createPage({ id: pageIdOf(page.id), name: page.title });
        else editor.updatePage({ id: pageIdOf(page.id), name: page.title });
      }
      const first = loaded.pages[0];
      if (first && !loaded.pages.some((p) => pageIdOf(p.id) === editor.getCurrentPageId())) editor.setCurrentPage(pageIdOf(first.id));
    },
    { history: "ignore" },
  );
  const wanted = new Set<string>();
  asServer(editor, () => {
    for (const page of loaded.pages) {
      const sections: TLShapeId[] = [];
      for (const card of page.cards) {
        const id = shapeIdOf(page.id, card.id);
        wanted.add(id);
        placeCard(editor, card, id);
        if (card.section) sections.push(id);
      }
      if (sections.length) editor.sendToBack(sections);
      for (const header of page.layout?.threads ?? []) {
        const id = threadIdOf(page.id, header.id);
        wanted.add(id);
        placeThread(editor, page.id, header, id);
      }
      for (const [name, arrow] of Object.entries(page.arrows ?? {})) {
        const id = arrowIdOf(page.id, name);
        const from = shapeIdOf(page.id, arrow.from);
        const to = shapeIdOf(page.id, arrow.to);
        if (!editor.getShape(from) || !editor.getShape(to)) continue;
        wanted.add(id);
        if (!editor.getShape(id)) {
          editor.createShape({ id, type: "arrow", parentId: pageIdOf(page.id), x: 0, y: 0, isLocked: true, props: { richText: toRichText(arrow.label ?? ""), color: "grey", size: "s" } });
          editor.createBindings([
            { type: "arrow", fromId: id, toId: from, props: { terminal: "start", normalizedAnchor: { x: 0.5, y: 0.5 }, isExact: false, isPrecise: false } },
            { type: "arrow", fromId: id, toId: to, props: { terminal: "end", normalizedAnchor: { x: 0.5, y: 0.5 }, isExact: false, isPrecise: false } },
          ]);
        }
      }
    }
    for (const page of editor.getPages()) for (const id of editor.getPageShapeIds(page.id)) if (!wanted.has(id)) editor.deleteShape(id);
  });
  editor.run(
    () => {
      for (const page of editor.getPages()) if (!loaded.pages.some((p) => pageIdOf(p.id) === page.id) && editor.getPages().length > 1) editor.deletePage(page.id);
    },
    { history: "ignore" },
  );
}

function placeThread(editor: Editor, page: string, header: { id: string; title: string; x: number; y: number; w: number }, id: TLShapeId): void {
  const existing = editor.getShape<ThreadShape>(id);
  const props = { w: header.w, h: 32, page, thread: header.id, title: header.title };
  if (!existing) editor.createShape<ThreadShape>({ id, type: THREAD, parentId: pageIdOf(page), x: header.x, y: header.y, props });
  else if (existing.x !== header.x || existing.y !== header.y || existing.props.w !== props.w || existing.props.title !== props.title) editor.updateShape<ThreadShape>({ id, type: THREAD, x: header.x, y: header.y, props });
}

function placeCard(editor: Editor, card: Card, id: TLShapeId): void {
  const existing = editor.getShape<CardShape>(id);
  const h = card.collapsed ? COLLAPSED_H : card.h;
  const props = { w: card.w, h, page: card.page, card: card.id };
  if (!existing) editor.createShape<CardShape>({ id, type: CARD, parentId: pageIdOf(card.page), x: card.x, y: card.y, props });
  else if (existing.x !== card.x || existing.y !== card.y || existing.props.w !== card.w || existing.props.h !== h) editor.updateShape<CardShape>({ id, type: CARD, x: card.x, y: card.y, props });
}

function listen(editor: Editor): () => void {
  const events = new EventSource(`${BASE}/api/events`);
  let lost = false;
  const reload = () => void loadBoard().then((loaded) => mirror(editor, loaded));
  events.onmessage = (message) => {
    const event = JSON.parse(message.data) as Record<string, any>;
    if (event.type === "board") reload();
    if (event.type === "card-state") cardStates.set({ ...cardStates.get(), [cardKey(event.page, event.card)]: event.state });
    if (event.type === "card" && event.from !== TAB) {
      const current = board.get();
      if (current) {
        const pages = current.pages.map((p) => (p.id === event.page ? { ...p, cards: p.cards.map((c) => (c.id === event.card.id ? event.card : c)) } : p));
        board.set({ ...current, pages });
      }
      asServer(editor, () => placeCard(editor, event.card, shapeIdOf(event.page, event.card.id)));
    }
    if (event.type === "variable" && event.from !== TAB) setValue(event.page, event.name, event.variable.value);
    if (event.type === "comment") void loadComments();
    if (event.type === "spaced") {
      const moves = event.moved as { id: string; from: { x: number; y: number }; to: { x: number; y: number } }[];
      const page = event.page as string;
      pushUndo({
        undo: () => {
          for (const move of moves) void saveCard(page, move.id, { ...move.from, from: "undo" });
        },
        redo: () => {
          for (const move of moves) void saveCard(page, move.id, { ...move.to, from: "undo" });
        },
      });
    }
  };
  events.onerror = () => {
    lost = true;
    problem.set("lost the connection to the tabula server; it reconnects on its own when the server is back");
  };
  events.onopen = () => {
    problem.set(null);
    if (lost) reload();
    lost = false;
  };
  return () => events.close();
}

/**
 * Alignment while dragging, after folio's: a moved or resized card snaps its edges and centre to the other cards'
 * edges and centres within 4 screen px, and the guides show in one blue (#0a84ff) only while the drag lasts.
 * Holding Cmd/Ctrl during the drag turns snapping off (tldraw keeps Alt for its own use).
 */
const SNAP_BLUE = "#0a84ff";

/** Follow the pointer on the page, for the frames that wake as it comes near them. */
function trackPointer(editor: Editor): () => void {
  let frame = 0;
  let last: PointerEvent | null = null;
  const onMove = (event: PointerEvent) => {
    last = event;
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      if (last) pointerAt.set(editor.screenToPage({ x: last.clientX, y: last.clientY }));
    });
  };
  addEventListener("pointermove", onMove, { capture: true, passive: true });
  return () => {
    removeEventListener("pointermove", onMove, { capture: true });
    cancelAnimationFrame(frame);
  };
}

/** On a board with a grid, tldraw's grid mode on with the board's row as its step; the column guides draw while a card moves (GridGuides). */
function applyBoardGrid(editor: Editor, grid: Board["grid"]): void {
  editor.updateInstanceState({ isGridMode: !!grid });
  if (grid) editor.updateDocumentSettings({ gridSize: grid.row });
}

function alignWhileDragging(editor: Editor): void {
  editor.user.updateUserPreferences({ isSnapMode: true });
  editor.updateThemes((themes) => {
    const theme = themes.default;
    return { ...themes, default: { ...theme, colors: { ...theme.colors, light: { ...theme.colors.light, snap: SNAP_BLUE }, dark: { ...theme.colors.dark, snap: SNAP_BLUE } } } };
  });
}

/** Write a user's move or resize back once the drag settles, and keep it for undo. */
function keepCardsInSync(editor: Editor): () => void {
  const pending = new Map<string, ReturnType<typeof setTimeout>>();
  const startedAt = new Map<string, { x: number; y: number; w: number; h: number }>();
  const settled: Step[] = [];
  let flush: ReturnType<typeof setTimeout> | undefined;
  const keep = (step: Step) => {
    settled.push(step);
    clearTimeout(flush);
    flush = setTimeout(() => pushUndo(together(settled.splice(0))), 40);
  };
  const stopChanges = editor.sideEffects.registerAfterChangeHandler("shape", (before, after, source) => {
    if (source !== "user" || after.type !== CARD) return;
    const shape = after as CardShape;
    const old = before as CardShape;
    if (old.props.w === shape.props.w && old.props.h === shape.props.h && wholeItemSelected(editor, shape)) return;
    if (!startedAt.has(shape.id)) startedAt.set(shape.id, { x: Math.round(old.x), y: Math.round(old.y), w: Math.round(old.props.w), h: Math.round(old.props.h) });
    clearTimeout(pending.get(shape.id));
    pending.set(
      shape.id,
      setTimeout(() => {
        const latest = editor.getShape<CardShape>(shape.id);
        const start = startedAt.get(shape.id);
        startedAt.delete(shape.id);
        if (!latest || !start) return;
        const box = { x: Math.round(latest.x), y: Math.round(latest.y), w: Math.round(latest.props.w), h: Math.round(latest.props.h) };
        const card = board.get()?.pages.find((p) => p.id === latest.props.page)?.cards.find((c) => c.id === latest.props.card);
        const send = (to: typeof box) => (card?.collapsed ? { x: to.x, y: to.y, w: to.w } : to);
        void saveCard(latest.props.page, latest.props.card, send(box));
        keep({ undo: () => void saveCard(latest.props.page, latest.props.card, { ...send(start), from: "undo" }), redo: () => void saveCard(latest.props.page, latest.props.card, { ...send(box), from: "undo" }) });
      }, 250),
    );
  });
  const stopCreates = editor.sideEffects.registerAfterCreateHandler("shape", (shape, source) => {
    if (source !== "user") return;
    const card = shape as CardShape;
    const known = shape.type === CARD && board.get()?.pages.some((p) => p.id === card.props.page && p.cards.some((c) => c.id === card.props.card) && shapeIdOf(p.id, card.props.card) === shape.id);
    if (!known) queueMicrotask(() => editor.store.mergeRemoteChanges(() => editor.deleteShape(shape.id)));
  });
  const stopDeletes = editor.sideEffects.registerBeforeDeleteHandler("shape", (shape, source) => {
    if (source === "user" && (shape.type === CARD || shape.type === THREAD || shape.type === "arrow")) return false;
  });
  return () => {
    stopChanges();
    stopCreates();
    stopDeletes();
  };
}

/**
 * Files, addresses and words dropped or pasted on the board become cards where they fell: a file is uploaded and shown
 * as an embed; a DOI, doi.org, arXiv or PubMed address a paper; YouTube, a PDF or any other address an embed; other
 * words a text block.
 */
function takeContent(editor: Editor): () => void {
  const page = () => boardPageOf(editor);
  const place = (point?: { x: number; y: number }) => point ?? editor.getViewportPageBounds().center;
  const fromText = (text: string, at: { x: number; y: number }) => {
    const words = text.trim();
    const doi = /^(?:https?:\/\/(?:dx\.)?doi\.org\/|doi:\s*)?(10\.\d{4,9}\/\S+)$/i.exec(words);
    const arxiv = /^(?:arxiv:|https?:\/\/arxiv\.org\/abs\/)(\d{4}\.\d{4,5})/i.exec(words);
    const pubmed = /^(?:pmid:\s*|https?:\/\/pubmed\.ncbi\.nlm\.nih\.gov\/)(\d+)\/?$/i.exec(words);
    const cite = doi ? `doi:${doi[1]}` : arxiv ? `arxiv:${arxiv[1]}` : pubmed ? `pmid:${pubmed[1]}` : null;
    if (cite) return void addCard(page(), { id: freeId(page(), cite.replace(/[:/.]/g, "-")), cite, x: Math.round(at.x), y: Math.round(at.y), w: 420, h: 120 });
    if (/^https?:\/\/\S+$/.test(words)) {
      const url = new URL(words);
      return void addCard(page(), { id: freeId(page(), url.hostname.replace(/^www\./, "")), title: url.hostname, embed: words, x: Math.round(at.x), y: Math.round(at.y), w: 480, h: /youtu\.?be/.test(words) ? 298 : 240 });
    }
    void addCard(page(), { id: freeId(page(), "text"), text: words, x: Math.round(at.x), y: Math.round(at.y), w: 360, h: 40 });
  };
  editor.registerExternalContentHandler("files", async ({ files, point }) => {
    const at = place(point);
    for (const [i, file] of files.entries()) await uploadFile(page(), file, { x: at.x + i * 32, y: at.y + i * 32 });
  });
  editor.registerExternalContentHandler("url", async ({ url, point }) => fromText(url, place(point)));
  editor.registerExternalContentHandler("text", async ({ text, point }) => fromText(text, place(point)));
  const onPaste = (event: ClipboardEvent) => {
    const target = document.activeElement;
    if (READ_ONLY || viewOnly.get() || (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || (target as HTMLElement).isContentEditable))) return;
    const files = [...(event.clipboardData?.files ?? [])];
    const text = event.clipboardData?.getData("text/plain") ?? "";
    if (!files.length && !text.trim()) return;
    event.preventDefault();
    const at = place();
    if (files.length) for (const [i, file] of files.entries()) void uploadFile(page(), file, { x: at.x + i * 32, y: at.y + i * 32 });
    else fromText(text, at);
  };
  addEventListener("paste", onPaste);
  return () => removeEventListener("paste", onPaste);
}

/** The card the user clicked into keeps the wheel until the pointer leaves it or Escape is pressed. */
function releaseActiveCard(): () => void {
  const onMove = (event: PointerEvent) => {
    const key = activeCard.get();
    if (!key) return;
    const [page, card] = key.split("/");
    if (!(event.target as Element | null)?.closest?.(`[data-shape-id="${shapeIdOf(page!, card!)}"]`)) activeCard.set(null);
  };
  const onKey = (event: KeyboardEvent) => {
    if (event.key === "Escape") activeCard.set(null);
  };
  addEventListener("pointermove", onMove, true);
  addEventListener("keydown", onKey, true);
  return () => {
    removeEventListener("pointermove", onMove, true);
    removeEventListener("keydown", onKey, true);
  };
}

/**
 * tldraw ignores the wheel while it thinks it lacks focus, and focus leaves it whenever a card's frame or a field takes
 * it. A wheel over the board while no card is active belongs to the board, so the board takes the focus state back.
 * Ctrl/Cmd+wheel and Safari's gesture events (a pinch) never reach the browser's own page zoom, wherever they land:
 * an active card, a panel, the rail.
 */
function wheelAlwaysMovesBoard(editor: Editor): () => void {
  const onWheel = (event: WheelEvent) => {
    if (event.ctrlKey || event.metaKey) event.preventDefault();
    if (activeCard.get() || !(event.target as Element | null)?.closest?.(".tl-canvas")) return;
    boardWheel.at = performance.now();
    if (!editor.getInstanceState().isFocused) editor.updateInstanceState({ isFocused: true });
  };
  const onGesture = (event: Event) => event.preventDefault();
  addEventListener("wheel", onWheel, { capture: true, passive: false });
  addEventListener("gesturestart", onGesture);
  addEventListener("gesturechange", onGesture);
  return () => {
    removeEventListener("wheel", onWheel, { capture: true });
    removeEventListener("gesturestart", onGesture);
    removeEventListener("gesturechange", onGesture);
  };
}

/**
 * tldraw writes the zoom into a CSS variable on its container at every step of a zoom, and the browser then restyles
 * every element of every card (measured: 4.4 ms a step on a board of Markdown and math, most of a frame). The variable
 * only sizes tldraw's own handles and outlines, so it is written once the zoom has settled for 120 ms.
 */
function settleZoomVariable(editor: Editor): () => void {
  const style = editor.getContainer().style;
  const set = style.setProperty.bind(style);
  let timer: ReturnType<typeof setTimeout> | undefined;
  style.setProperty = (name: string, value: string | null, priority?: string) => {
    if (name !== "--tl-zoom") return set(name, value, priority);
    clearTimeout(timer);
    timer = setTimeout(() => set(name, value, priority), 120);
  };
  return () => {
    clearTimeout(timer);
    style.setProperty = set;
  };
}

/** Keep the page and camera for this tab, and the page in the address, so a reload or a shared address comes back here. */
function keepView(editor: Editor): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const save = () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      try {
        sessionStorage.setItem(VIEW_KEY, JSON.stringify({ page: boardPageOf(editor), camera: editor.getCamera() }));
      } catch {
        return;
      }
      const params = new URLSearchParams(location.search);
      if (params.get("page") !== boardPageOf(editor)) {
        params.set("page", boardPageOf(editor));
        params.delete("card");
        history.replaceState(history.state, "", `?${params}`);
      }
    }, 300);
  };
  const stop = editor.store.listen(save, { scope: "session" });
  const onPop = (event: PopStateEvent) => {
    const state = (event.state ?? {}) as { page?: string; card?: string | null };
    const params = new URLSearchParams(location.search);
    const page = state.page ?? params.get("page");
    if (page) goTo(editor, page, state.card ?? params.get("card"), false);
  };
  addEventListener("popstate", onPop);
  return () => {
    stop();
    removeEventListener("popstate", onPop);
  };
}

/** Where to look first: the address's page and card, else the view this tab last had, else every page fitted. */
function firstView(editor: Editor, loaded: Board): void {
  for (const page of loaded.pages) {
    editor.setCurrentPage(pageIdOf(page.id));
    fitCards(editor, false);
  }
  const page = query.get("page");
  if (page && loaded.pages.some((p) => p.id === page)) return goTo(editor, page, query.get("card"), false);
  try {
    const kept = JSON.parse(sessionStorage.getItem(VIEW_KEY) ?? "null") as { page: string; camera: { x: number; y: number; z: number } } | null;
    if (kept && loaded.pages.some((p) => p.id === kept.page)) {
      editor.setCurrentPage(pageIdOf(kept.page));
      editor.setCamera(kept.camera, { immediate: true });
      return;
    }
  } catch {
    // no stored view: fall through to the first page
  }
  if (loaded.pages[0]) editor.setCurrentPage(pageIdOf(loaded.pages[0].id));
}

/** Shot mode, for the server's screenshots: one page, the camera on the region, then a ready flag. */
async function shoot(editor: Editor): Promise<void> {
  if (!SHOT_PAGE || !SHOT_REGION) return;
  editor.setCurrentPage(pageIdOf(SHOT_PAGE));
  const [x, y, w, h] = SHOT_REGION as [number, number, number, number];
  editor.zoomToBounds({ x, y, w, h }, { inset: 0, immediate: true });
  for (let i = 0; i < 150; i++) {
    const images = [...document.querySelectorAll("img")];
    const busy = Object.values(cardStates.get()).some((s) => s.running);
    if (!busy && images.every((image) => image.complete)) break;
    await new Promise((r) => setTimeout(r, 200));
  }
  await new Promise((r) => setTimeout(r, 1500));
  (window as unknown as { __TABULA_READY__: boolean }).__TABULA_READY__ = true;
}

/** Tell the server how this page came to load (a first visit, a reload, Back/Forward, the browser restoring a discarded tab), so an unexpected reload can be traced. */
function reportLoad(): void {
  const entry = performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined;
  const body = { port: Number(location.port), page: `/${TOKEN}/`, how: entry?.type ?? "unknown", discarded: (document as unknown as { wasDiscarded?: boolean }).wasDiscarded ?? false };
  void fetch("/api/loaded", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }).catch(() => undefined);
}

export function App() {
  const [editor, setEditor] = useState<Editor | null>(null);
  const message = useValue(problem);
  const look = useValue("look", () => board.get()?.look ?? "cards", []);
  const locked = useValue(viewOnly);
  useEffect(() => {
    document.documentElement.dataset.look = look;
  }, [look]);
  useEffect(() => {
    if (!editor || READ_ONLY) return;
    if (locked) editor.setCurrentTool("select");
    editor.updateInstanceState({ isReadonly: locked });
  }, [editor, locked]);
  useEffect(() => {
    if (!editor) return;
    (window as unknown as { __TABULA_EDITOR__: Editor }).__TABULA_EDITOR__ = editor;
    let stopped = false;
    if (READ_ONLY) editor.updateInstanceState({ isReadonly: true });
    alignWhileDragging(editor);
    const stops = [settleZoomVariable(editor), keepCardsInSync(editor), keepGroupsSelected(editor), startThreadDrag(editor, () => void loadBoard().then((loaded) => mirror(editor, loaded))), listen(editor), releaseActiveCard(), wheelAlwaysMovesBoard(editor), trackPointer(editor), stripTldrawTitles(editor), ...(READ_ONLY ? [] : [takeContent(editor)])];
    void loadBoard().then((loaded) => {
      if (stopped) return;
      mirror(editor, loaded);
      if (SHOT_PAGE) void shoot(editor);
      else {
        firstView(editor, loaded);
        stops.push(keepView(editor));
      }
    });
    void loadComments();
    if (!SHOT_PAGE) reportLoad();
    return () => {
      stopped = true;
      for (const stop of stops) stop();
    };
  }, [editor]);
  return (
    <div className={SHOT_PAGE ? "app shot" : "app"}>
      <div className="canvas">
        <Tldraw hideUi shapeUtils={shapeUtils} overlayUtils={overlayUtils} options={{ snapThreshold: 4 }} onMount={setEditor} components={SHOT_PAGE ? { Grid: null } : { InFrontOfTheCanvas: InFront, Grid: GridGuides }} />
      </div>
      {editor && !SHOT_PAGE ? (
        <>
          <Rail editor={editor} />
          {locked ? null : <Toolbar editor={editor} />}
          <Panel editor={editor} />
          <SearchDialog editor={editor} />
        </>
      ) : null}
      {message && !SHOT_PAGE ? <div className="problem">{message}</div> : null}
      <Notice />
    </div>
  );
}
