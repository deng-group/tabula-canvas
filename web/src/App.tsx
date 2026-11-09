/**
 * The board in tldraw. Each board page is a tldraw page and each card a card shape; moving or resizing a card writes
 * it back to the server, and the server's events move it here. Nothing but cards lives on the canvas: tldraw's own
 * tools and menus are hidden, and any other shape is removed as soon as it appears.
 */
import { useEffect, useState } from "react";
import { Tldraw, useValue, type Editor, type TLPageId, type TLShapeId } from "tldraw";
import "tldraw/tldraw.css";
import { CARD, CardShapeUtil, type CardShape } from "./CardShape";
import { CommentLayer } from "./Comments";
import { Panel } from "./Panel";
import { BASE, board, cardKey, cardStates, loadBoard, loadComments, problem, READ_ONLY, saveCard, setValue, TAB, type Board, type Card } from "./model";
import { Rail } from "./Rail";
import { fitCards, TextPlacer, Toolbar } from "./Toolbar";

function InFront() {
  return (
    <>
      <CommentLayer />
      <TextPlacer />
    </>
  );
}

const shapeUtils = [CardShapeUtil];

export const pageIdOf = (page: string) => `page:${page}` as TLPageId;
export const shapeIdOf = (page: string, card: string) => `shape:${page}__${card}` as TLShapeId;
export const boardPageOf = (editor: Editor) => editor.getCurrentPageId().slice("page:".length);

const query = new URLSearchParams(location.search);
export const SHOT_PAGE = query.get("shot");
const SHOT_REGION = query.get("region")?.split(",").map(Number) ?? null;

/** The server's own changes go in on the read-only address too, where tldraw otherwise refuses every change. */
function unlocked(editor: Editor, change: () => void): void {
  if (!READ_ONLY) return change();
  editor.updateInstanceState({ isReadonly: false });
  try {
    change();
  } finally {
    editor.updateInstanceState({ isReadonly: true });
  }
}

/** Make tldraw's pages and shapes match the board, without recording any of it as the user's change. */
function mirror(editor: Editor, loaded: Board): void {
  unlocked(editor, () => mirrorUnlocked(editor, loaded));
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
      for (const card of page.cards) {
        const id = shapeIdOf(page.id, card.id);
        wanted.add(id);
        placeCard(editor, card, id);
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

/** A change that came from the server: marked remote, so the sync handlers neither send it back nor block it. */
function asServer(editor: Editor, change: () => void): void {
  unlocked(editor, () => editor.store.mergeRemoteChanges(() => editor.run(change, { history: "ignore", ignoreShapeLock: true })));
}

function placeCard(editor: Editor, card: Card, id: TLShapeId): void {
  const existing = editor.getShape<CardShape>(id);
  const props = { w: card.w, h: card.h, page: card.page, card: card.id };
  if (!existing) editor.createShape<CardShape>({ id, type: CARD, parentId: pageIdOf(card.page), x: card.x, y: card.y, props });
  else if (existing.x !== card.x || existing.y !== card.y || existing.props.w !== card.w || existing.props.h !== card.h)
    editor.updateShape<CardShape>({ id, type: CARD, x: card.x, y: card.y, props });
}

function listen(editor: Editor): () => void {
  const events = new EventSource(`${BASE}/api/events`);
  events.onmessage = (message) => {
    const event = JSON.parse(message.data) as Record<string, any>;
    if (event.type === "board") void loadBoard().then((loaded) => mirror(editor, loaded));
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
  };
  events.onerror = () => problem.set("lost the connection to the tabula server; it reconnects on its own when the server is back");
  events.onopen = () => problem.set(null);
  return () => events.close();
}

/** Write a user's move or resize back once the drag settles. */
/**
 * Alignment while dragging, after folio's: a moved or resized card snaps its edges and centre to the other cards'
 * edges and centres within 4 screen px, and the guides show in one blue (#0a84ff) only while the drag lasts.
 * Holding Cmd/Ctrl during the drag turns snapping off (tldraw keeps Alt for its own use).
 */
const SNAP_BLUE = "#0a84ff";

function alignWhileDragging(editor: Editor): void {
  editor.user.updateUserPreferences({ isSnapMode: true });
  editor.updateThemes((themes) => {
    const theme = themes.default;
    return { ...themes, default: { ...theme, colors: { ...theme.colors, light: { ...theme.colors.light, snap: SNAP_BLUE }, dark: { ...theme.colors.dark, snap: SNAP_BLUE } } } };
  });
}

function keepCardsInSync(editor: Editor): () => void {
  const pending = new Map<string, ReturnType<typeof setTimeout>>();
  const stopChanges = editor.sideEffects.registerAfterChangeHandler("shape", (_before, after, source) => {
    if (source !== "user" || after.type !== CARD) return;
    const shape = after as CardShape;
    clearTimeout(pending.get(shape.id));
    pending.set(
      shape.id,
      setTimeout(() => {
        const latest = editor.getShape<CardShape>(shape.id);
        if (!latest) return;
        void saveCard(latest.props.page, latest.props.card, { x: Math.round(latest.x), y: Math.round(latest.y), w: Math.round(latest.props.w), h: Math.round(latest.props.h) });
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
    if (source === "user" && shape.type === CARD) return false;
  });
  return () => {
    stopChanges();
    stopCreates();
    stopDeletes();
  };
}

/** Shot mode, for the server's comment screenshots: one page, the camera on the region, then a ready flag. */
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

export function App() {
  const [editor, setEditor] = useState<Editor | null>(null);
  const message = useValue(problem);
  useEffect(() => {
    if (!editor) return;
    (window as unknown as { __TABULA_EDITOR__: Editor }).__TABULA_EDITOR__ = editor;
    let stopped = false;
    if (READ_ONLY) editor.updateInstanceState({ isReadonly: true });
    alignWhileDragging(editor);
    const stopSync = keepCardsInSync(editor);
    const stopEvents = listen(editor);
    void loadBoard().then((loaded) => {
      if (stopped) return;
      mirror(editor, loaded);
      if (SHOT_PAGE) void shoot(editor);
      else {
        for (const page of loaded.pages) {
          editor.setCurrentPage(pageIdOf(page.id));
          fitCards(editor, false);
        }
        if (loaded.pages[0]) editor.setCurrentPage(pageIdOf(loaded.pages[0].id));
      }
    });
    void loadComments();
    void fetch("/api/loaded", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ port: Number(location.port) }) });
    return () => {
      stopped = true;
      stopSync();
      stopEvents();
    };
  }, [editor]);
  return (
    <div className={SHOT_PAGE ? "app shot" : "app"}>
      <div className="canvas">
        <Tldraw hideUi shapeUtils={shapeUtils} options={{ snapThreshold: 4 }} onMount={setEditor} components={SHOT_PAGE ? {} : { InFrontOfTheCanvas: InFront }} />
      </div>
      {editor && !SHOT_PAGE ? (
        <>
          <Rail editor={editor} />
          <Toolbar editor={editor} />
          <Panel editor={editor} />
        </>
      ) : null}
      {message && !SHOT_PAGE ? <div className="problem">{message}</div> : null}
    </div>
  );
}
