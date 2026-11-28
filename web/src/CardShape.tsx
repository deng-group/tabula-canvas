/**
 * The one shape on a tabula canvas, a card, in its kinds: a script's output (HTML, image, table, chart), a text block in
 * Markdown, a control, an embed (a file or a web address: HTML, PDF, image, video, YouTube, a link preview), a button,
 * a section, a paper. The title bar drags a card; the body belongs to its content.
 *
 * The wheel, the pinch and a right-button drag belong to the board: over any card they move and zoom the canvas, also
 * over an HTML frame, whose wheel events are passed up to the canvas and whose right-button drags pan it. A smart card
 * is the exception: over a drawing surface in a frame (a canvas: a cavitas viewer, a WebGL plot), or wherever the
 * frame's page takes the wheel itself, the wheel, the pinch and the right button belong to the card, so rotating,
 * panning and zooming a structure never moves the board. A wheel gesture that began on the board stays the board's
 * while it lasts, even as a smart card slides under the pointer. Clicking into a card hands it the wheel (a blue outline shows it)
 * until the pointer leaves the card or Escape is pressed; clicks always reach the content, so links and buttons work
 * at once. A frame from another site (YouTube, a PDF viewer) cannot pass its wheel up, so a clear shield lies over it
 * until it is clicked.
 *
 * A card takes the height of its content: the browser measures it and the server stores it and moves the cards below.
 * A card with `fixed` keeps its height; one whose content is cut off says so to the server, for `tabula check`.
 */
import { ChevronDown, Link2 } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { BaseBoxShapeUtil, HTMLContainer, resizeBox, T, useEditor, useValue, type Editor, type RecordProps, type TLResizeInfo, type TLShape } from "tldraw";
import { columnAt, columnX, spanOf, spanWidth, toRow, type Grid } from "../../src/core/grid";
import { embedSource, fillValues } from "../../src/core/refs";
import { ChartView } from "./Chart";
import { CodeView } from "./Code";
import { Control } from "./Controls";
import { MarkdownView, MathText } from "./Markdown";
import { activeCard, addCard, boardWheel, pointerAt, searching, smartGestures, warmsAll, BASE, board, cardKey, figureNumber, cardStates, citations, fitCard, openPopouts, PREFIX, preview, READ_ONLY, reportOverflow, saveCard, shapeIdOf, values, type Card, type CardOutput, type Citation, type Preview } from "./model";
import { enterGroup } from "./groups";
import { followLink } from "./navigate";
import { pushUndo } from "./undo";

export const CARD = "card";

declare module "tldraw" {
  export interface TLGlobalShapePropsMap {
    [CARD]: { w: number; h: number; page: string; card: string };
  }
}

export type CardShape = TLShape<typeof CARD>;

export const TITLE_BAR = 20;
export const COLLAPSED_H = 28;

const SHOT = new URLSearchParams(location.search).has("shot");
const SETTLE = new URLSearchParams(location.search).has("settle");
const measuring = !READ_ONLY && (!SHOT || SETTLE);

/** While the server measures every card headless (`tabula settle`), nothing is culled, so a card far off the screen is measured too. */
export const SETTLING = SETTLE;

/** The grid a card on this page snaps to: the board's, unless the page is laid out by threads. */
function gridFor(page: string): Grid | null {
  const current = board.get();
  if (!current?.grid || current.pages.find((p) => p.id === page)?.threads?.length) return null;
  return current.grid;
}

const findCard = (page: string, id: string): Card | undefined => board.get()?.pages.find((p) => p.id === page)?.cards.find((c) => c.id === id);

/** Send the height the card's content needs; the server keeps the page tidy around it. A fixed card only reports what it cuts off. */
function useFit(card: Card | undefined, measure: () => number | null, chrome: number, deps: unknown[]) {
  const sent = useRef(0);
  useEffect(() => {
    if (!card || READ_ONLY) return;
    const timer = setTimeout(() => {
      const content = measure();
      if (content === null || content <= 0) return;
      const wanted = Math.ceil(content + chrome);
      if (card.fixed || (SHOT && !SETTLE)) {
        void reportOverflow(card.page, card.id, wanted > card.h + 2 ? Math.ceil(content + chrome) : null).catch(() => undefined);
        return;
      }
      if (!measuring || Math.abs(wanted - card.h) < 2 || sent.current === wanted) return;
      sent.current = wanted;
      void fitCard(card.page, card.id, wanted).catch(() => undefined);
    }, 250);
    return () => clearTimeout(timer);
  }, [card?.h, card?.fixed, chrome, ...deps]);
}

/** How far (screen px) a right-button press must move before it pans the board instead of opening the menu. */
const RIGHT_PAN_START = 4;

/** How long (ms) after the board's last wheel event a wheel gesture still belongs to the board. */
const WHEEL_LATCH = 250;

/** Whether a point of a frame's page lies over a drawing surface (a canvas), which takes the wheel and the right button itself; a canvas inside an open shadow root (a cavitas viewer draws there) counts too. */
function overDrawing(root: Document | ShadowRoot, x: number, y: number, seen: Set<Document | ShadowRoot> = new Set()): boolean {
  seen.add(root);
  for (const element of root.elementsFromPoint(x, y)) {
    if (element.tagName === "CANVAS") return true;
    const shadow = element.shadowRoot;
    if (shadow && !seen.has(shadow) && overDrawing(shadow, x, y, seen)) return true;
  }
  return false;
}

/**
 * Pass a same-site frame's wheel to the canvas unless its card is the active one or the wheel is the smart card's own,
 * keep its scrolls from reaching the page, make a click in it activate the card, and let a right-button drag in it pan
 * the board as it does on the canvas, except over a drawing surface, where the card's page gets the right button.
 */
function controlFrame(frame: HTMLIFrameElement, key: string, editor: Editor): (() => void) | null {
  let doc: Document | null = null;
  try {
    doc = frame.contentDocument;
  } catch {
    return null;
  }
  const win = frame.contentWindow;
  if (!doc || !win) return null;
  doc.documentElement.style.overscrollBehavior = "none";
  const onWheel = (event: WheelEvent) => {
    const latched = performance.now() - boardWheel.at < WHEEL_LATCH;
    const own = !latched && smartGestures.get().wheel && (event.defaultPrevented || overDrawing(doc!, event.clientX, event.clientY));
    if (event.ctrlKey || event.metaKey) event.preventDefault();
    if (own || (!latched && activeCard.get() === key)) return;
    event.preventDefault();
    boardWheel.at = performance.now();
    const rect = frame.getBoundingClientRect();
    const scale = rect.width / (frame.clientWidth || rect.width);
    frame.dispatchEvent(
      new WheelEvent("wheel", {
        clientX: rect.left + event.clientX * scale,
        clientY: rect.top + event.clientY * scale,
        deltaX: event.deltaX,
        deltaY: event.deltaY,
        deltaMode: event.deltaMode,
        ctrlKey: event.ctrlKey,
        metaKey: event.metaKey,
        shiftKey: event.shiftKey,
        altKey: event.altKey,
        bubbles: true,
        cancelable: true,
      }),
    );
  };
  let rightFrom: { x: number; y: number } | null = null;
  let rightPanned = false;
  const onDown = (event: PointerEvent) => {
    if (event.button !== 2) return activeCard.set(key);
    if (smartGestures.get().right && overDrawing(doc!, event.clientX, event.clientY)) return;
    event.stopPropagation();
    rightFrom = { x: event.screenX, y: event.screenY };
    rightPanned = false;
    try {
      (event.target as Element).setPointerCapture(event.pointerId);
    } catch {
      return;
    }
  };
  const onMove = (event: PointerEvent) => {
    if (!rightFrom) return;
    event.stopPropagation();
    const dx = event.screenX - rightFrom.x;
    const dy = event.screenY - rightFrom.y;
    if (!rightPanned && Math.hypot(dx, dy) < RIGHT_PAN_START) return;
    rightPanned = true;
    rightFrom = { x: event.screenX, y: event.screenY };
    const camera = editor.getCamera();
    editor.setCamera({ x: camera.x + dx / camera.z, y: camera.y + dy / camera.z, z: camera.z }, { immediate: true });
  };
  const onUp = (event: PointerEvent) => {
    if (!rightFrom || event.button !== 2) return;
    event.stopPropagation();
    rightFrom = null;
  };
  const onMenu = (event: MouseEvent) => {
    if (!rightPanned) return;
    event.preventDefault();
    event.stopPropagation();
    rightPanned = false;
  };
  const onKey = (event: KeyboardEvent) => {
    if (event.key === "Escape") activeCard.set(null);
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
      event.preventDefault();
      searching.set(true);
    }
  };
  win.addEventListener("wheel", onWheel, { passive: false });
  win.addEventListener("pointerdown", onDown, true);
  win.addEventListener("pointermove", onMove, true);
  win.addEventListener("pointerup", onUp, true);
  win.addEventListener("contextmenu", onMenu, true);
  win.addEventListener("keydown", onKey, true);
  return () => {
    try {
      win.removeEventListener("wheel", onWheel);
      win.removeEventListener("pointerdown", onDown, true);
      win.removeEventListener("pointermove", onMove, true);
      win.removeEventListener("pointerup", onUp, true);
      win.removeEventListener("contextmenu", onMenu, true);
      win.removeEventListener("keydown", onKey, true);
    } catch {
      return;
    }
  };
}

/**
 * A frame that never goes blank on an update: the new address loads out of sight and takes the old one's place once
 * it has loaded. `onFrame` gets the frame shown, to wire it and measure it.
 */
function SwapFrame({ src, sandbox, onFrame, title }: { src: string; sandbox?: string; onFrame: (frame: HTMLIFrameElement) => void; title: string }) {
  const [shown, setShown] = useState(src);
  const [next, setNext] = useState<string | null>(null);
  const current = useRef<HTMLIFrameElement>(null);
  useEffect(() => {
    if (src !== shown) setNext(src);
  }, [src]);
  return (
    <>
      <iframe ref={current} key={shown} className="card-frame" src={shown} sandbox={sandbox} aria-label={title} onLoad={(e) => onFrame(e.currentTarget)} />
      {next ? (
        <iframe
          key={next}
          className="card-frame incoming"
          src={next}
          sandbox={sandbox}
          aria-hidden="true"
          onLoad={() => {
            setShown(next);
            setNext(null);
          }}
        />
      ) : null}
    </>
  );
}

/** A same-site HTML frame: the board's wheel rules, the bound variables posted in, its content height measured. */
function HtmlFrame({ src, card, onHeight, bound, page, onLoaded }: { src: string; card: Card; onHeight: (h: number) => void; bound: string[]; page: string; onLoaded?: () => void }) {
  const editor = useEditor();
  const key = cardKey(card.page, card.id);
  const frame = useRef<HTMLIFrameElement | null>(null);
  const cleanup = useRef<(() => void) | null>(null);
  const live = useValue(
    "bound values",
    () => {
      const held = values.get()[page] ?? {};
      const picked: Record<string, number | string> = {};
      for (const name of bound) if (name in held) picked[name] = held[name]!;
      return JSON.stringify(picked);
    },
    [page, bound.join(",")],
  );
  const post = () => frame.current?.contentWindow?.postMessage({ board: "variables", values: JSON.parse(live) }, "*");
  useEffect(post, [live]);
  useEffect(() => () => cleanup.current?.(), []);
  return (
    <SwapFrame
      src={src}
      title={card.title || card.id}
      sandbox="allow-scripts allow-downloads allow-popups allow-popups-to-escape-sandbox allow-same-origin allow-forms"
      onFrame={(element) => {
        frame.current = element;
        cleanup.current?.();
        cleanup.current = controlFrame(element, key, editor);
        post();
        onLoaded?.();
        try {
          const doc = element.contentDocument!;
          const measure = () => onHeight(Math.ceil(doc.documentElement.getBoundingClientRect().height));
          const Observer = (element.contentWindow as unknown as { ResizeObserver: typeof ResizeObserver }).ResizeObserver;
          const observer = new Observer(measure);
          observer.observe(doc.documentElement);
          const stop = cleanup.current;
          cleanup.current = () => {
            observer.disconnect();
            stop?.();
          };
          measure();
        } catch {
          return;
        }
      }}
    />
  );
}

const NEAR_VIEWPORTS = 0.5;
const SMALL_ON_SCREEN = 200;
const HOVER_DELAY = 0;
const IDLE_AFTER_TOUCH = 4000;
/** How near (screen px) the pointer comes to a card before its frame wakes, so it is live by the time the pointer is over it. */
const APPROACH = 120;
/** How many frames the warm-up keeps live on the screen besides the ones under or near the pointer, and how often (ms) it wakes the next one. */
const MAX_WARM = 6;
const WARM_EVERY = 80;
const IDLE_AFTER_MEASURE = 400;
const MEASURE_STEADY = 600;
const SNAPSHOT_WAIT = 250;
const SEEN_SHARE_OF_CARD = 0.5;
const SCREEN_SHARE_KEPT_LIVE = 0.1;
const SNAPSHOT_DENSITY_MAX = 2;
const LAST_VIEW_EVERY = 1000;

/** Whether the board is moving under the pointer: a card dragged, resized or rotated, or the camera panning or zooming. Frames are not mounted, put to sleep or copied then, since each of those holds the main thread the drag needs. */
function boardMoving(editor: Editor): boolean {
  return editor.getCameraState() === "moving" || editor.isInAny("select.translating", "select.resizing", "select.rotating", "select.dragging_handle");
}

/** Run when the board is still and the browser has a spare moment. */
function whenIdle(run: () => void): void {
  if ("requestIdleCallback" in window) requestIdleCallback(run, { timeout: 500 });
  else setTimeout(run, 0);
}

/**
 * The warm-up: every frame on screen and big enough to read asks to go live once the board stops, and is woken one at a
 * time, nearest the pointer first, up to MAX_WARM at once, so a viewer is usually live before the pointer reaches it.
 */
const warmWaiting = new Map<string, { distance: () => number; grant: () => void }>();
const warmGranted = new Set<string>();
let warmTimer: ReturnType<typeof setTimeout> | undefined;

function askWarm(key: string, distance: () => number, grant: () => void): void {
  if (warmGranted.has(key)) return grant();
  warmWaiting.set(key, { distance, grant });
  pumpWarm();
}

function dropWarm(key: string): void {
  warmWaiting.delete(key);
  if (warmGranted.delete(key)) pumpWarm();
}

function pumpWarm(): void {
  if (warmTimer !== undefined) return;
  warmTimer = setTimeout(() => {
    warmTimer = undefined;
    if (!warmWaiting.size || warmGranted.size >= MAX_WARM) return;
    let nearest: string | null = null;
    let best = Infinity;
    for (const [key, entry] of warmWaiting) {
      const distance = entry.distance();
      if (distance < best) {
        best = distance;
        nearest = key;
      }
    }
    if (nearest === null) return;
    const entry = warmWaiting.get(nearest)!;
    warmWaiting.delete(nearest);
    warmGranted.add(nearest);
    entry.grant();
    pumpWarm();
  }, WARM_EVERY);
}

/** Fetch a frame's page ahead of its mount, once, so the mount reads it from the browser's cache. */
const prefetched = new Set<string>();
function prefetch(src: string): void {
  if (prefetched.has(src)) return;
  prefetched.add(src);
  void fetch(src, { priority: "low" } as RequestInit).catch(() => prefetched.delete(src));
}

/** Frames whose height has been measured in this page, by card and address, so an untouched card is mounted for that once only. */
const measured = new Set<string>();
/** The picture a frame answered to {board: "snapshot"} just before it unmounted, shown until the card's output changes. */
const snapshots = new Map<string, { src: string; png: string }>();
/** Frames that have said, by posting {board: "snapshots"}, that they answer {board: "snapshot"}. */
const answering = new WeakSet<MessageEventSource>();
addEventListener("message", (event) => {
  if ((event.data as { board?: unknown } | null)?.board === "snapshots" && event.source) answering.add(event.source);
});
const answersSnapshot = (frame: HTMLIFrameElement | null): boolean => !!frame?.contentWindow && answering.has(frame.contentWindow);

function askSnapshot(frame: HTMLIFrameElement | null): Promise<string | null> {
  const win = frame?.contentWindow;
  if (!win) return Promise.resolve(null);
  return new Promise((resolve) => {
    const finish = (png: string | null) => {
      removeEventListener("message", onMessage);
      clearTimeout(timer);
      resolve(png);
    };
    const onMessage = (event: MessageEvent) => {
      const data = event.data as { board?: string; png?: unknown } | null;
      if (event.source === win && data?.board === "snapshot" && typeof data.png === "string") finish(data.png);
    };
    const timer = setTimeout(() => finish(null), SNAPSHOT_WAIT);
    addEventListener("message", onMessage);
    win.postMessage({ board: "snapshot" }, "*");
  });
}

let probePen: CanvasRenderingContext2D | null = null;

/** Whether a canvas holds a drawn picture: a WebGPU canvas or a WebGL one that dropped its buffer reads back empty. */
function drawnOn(canvas: HTMLCanvasElement): boolean {
  probePen ??= Object.assign(document.createElement("canvas"), { width: 8, height: 8 }).getContext("2d", { willReadFrequently: true })!;
  const pen = probePen;
  pen.clearRect(0, 0, 8, 8);
  pen.drawImage(canvas, 0, 0, 8, 8);
  const pixels = pen.getImageData(0, 0, 8, 8).data;
  for (let i = 3; i < pixels.length; i += 4) if (pixels[i]! > 0) return true;
  return false;
}

/**
 * The frame's view as it is now, for the poster of a card put to sleep: the card's current poster underneath, and every drawn canvas of the frame (and of its shadow roots and same-site frames) copied over it at its place. Null when the frame is from another site or no canvas could be read. A live frame is copied every second, since a card that has left the screen is no longer drawn, unless it has said it answers {board: "snapshot"}: every copy of another frame's canvas holds GPU memory the browser frees late, and sixty live viewers copied every second grew it by about 100 MB a second.
 */
function captureFrame(frame: HTMLIFrameElement | null, under: HTMLImageElement | null): HTMLCanvasElement | null {
  if (!frame) return null;
  try {
    const width = frame.clientWidth;
    const height = frame.clientHeight;
    const top = frame.contentDocument;
    if (!top || !width || !height) return null;
    let pen: CanvasRenderingContext2D | null = null;
    const roots: { root: Document | ShadowRoot; x: number; y: number }[] = [{ root: top, x: 0, y: 0 }];
    while (roots.length) {
      const { root, x, y } = roots.shift()!;
      for (const element of root.querySelectorAll("*")) {
        if (element.shadowRoot) roots.push({ root: element.shadowRoot, x, y });
        if (element.tagName === "IFRAME") {
          try {
            const inner = (element as HTMLIFrameElement).contentDocument;
            const box = element.getBoundingClientRect();
            if (inner) roots.push({ root: inner, x: x + box.left, y: y + box.top });
          } catch {
            continue;
          }
        }
        if (element.tagName !== "CANVAS") continue;
        const canvas = element as HTMLCanvasElement;
        const box = canvas.getBoundingClientRect();
        if (box.width < 1 || box.height < 1 || !canvas.width || !canvas.height || !drawnOn(canvas)) continue;
        if (!pen) {
          const density = Math.min(SNAPSHOT_DENSITY_MAX, devicePixelRatio || 1);
          const picture = document.createElement("canvas");
          picture.width = Math.round(width * density);
          picture.height = Math.round(height * density);
          pen = picture.getContext("2d")!;
          pen.scale(density, density);
          if (under?.complete && under.naturalWidth > 0) pen.drawImage(under, 0, 0, width, height);
        }
        pen.drawImage(canvas, x + box.left, y + box.top, box.width, box.height);
      }
    }
    return pen?.canvas ?? null;
  } catch {
    return null;
  }
}

/**
 * An HTML card's frame, live only while it is worth a WebGL context and a page's worth of memory: on screen (plus half
 * a viewport around it), big enough on screen to be read, and touched (the pointer over the card, or clicked into). The
 * rest of the time a poster stands in at the same size and place: the server's PNG of the card, or, once the frame has
 * been live, a picture of the frame's own view taken as it was put to sleep (its answer to {board: "snapshot"}, else
 * its canvases copied over the poster). A frame goes live without being touched, and stays live, while at least half of
 * it is in view and that part fills a tenth of the screen, once the board stops moving. A settling
 * browser keeps every frame live, a shot every frame near its region.
 */
function PosterFrame({ src, card, onHeight }: { src: string; card: Card; onHeight: (h: number) => void }) {
  const editor = useEditor();
  const key = cardKey(card.page, card.id);
  const host = useRef<HTMLDivElement>(null);
  const touched = useRef(false);
  const steady = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(steady.current), []);
  const [, bump] = useState(0);
  const [hovering, setHovering] = useState(false);
  const [mounted, setMounted] = useState(SETTLE);
  const [loaded, setLoaded] = useState(false);
  const [broken, setBroken] = useState(false);
  const lastView = useRef<HTMLCanvasElement | null>(null);
  const liveFrame = () => host.current?.querySelector<HTMLIFrameElement>("iframe.card-frame:not(.incoming)") ?? null;
  const posterShown = () => host.current?.querySelector<HTMLImageElement>("img.card-poster") ?? null;
  useEffect(() => {
    if (!mounted) return;
    const timer = setInterval(() => {
      if (boardMoving(editor) || answersSnapshot(liveFrame())) return;
      whenIdle(() => {
        if (!boardMoving(editor)) lastView.current = captureFrame(liveFrame(), posterShown()) ?? lastView.current;
      });
    }, LAST_VIEW_EVERY);
    return () => clearInterval(timer);
  }, [mounted]);
  const active = useValue("active", () => activeCard.get() === key, [key]);
  const near = useValue(
    "near the viewport",
    () => {
      const bounds = editor.getShapePageBounds(shapeIdOf(card.page, card.id));
      const view = editor.getViewportPageBounds();
      if (!bounds) return true;
      const gx = view.w * NEAR_VIEWPORTS;
      const gy = view.h * NEAR_VIEWPORTS;
      return bounds.maxX > view.minX - gx && bounds.minX < view.maxX + gx && bounds.maxY > view.minY - gy && bounds.minY < view.maxY + gy;
    },
    [card.page, card.id],
  );
  const small = useValue("small on screen", () => card.w * editor.getZoomLevel() < SMALL_ON_SCREEN, [card.w]);
  const onScreen = useValue(
    "on screen",
    () => {
      const bounds = editor.getShapePageBounds(shapeIdOf(card.page, card.id));
      const view = editor.getViewportPageBounds();
      return !!bounds && bounds.maxX > view.minX && bounds.minX < view.maxX && bounds.maxY > view.minY && bounds.minY < view.maxY;
    },
    [card.page, card.id],
  );
  const approaching = useValue(
    "pointer approaching",
    () => {
      const at = pointerAt.get();
      const bounds = editor.getShapePageBounds(shapeIdOf(card.page, card.id));
      if (!at || !bounds) return false;
      const reach = APPROACH / editor.getZoomLevel();
      return at.x > bounds.minX - reach && at.x < bounds.maxX + reach && at.y > bounds.minY - reach && at.y < bounds.maxY + reach;
    },
    [card.page, card.id],
  );
  const [granted, setGranted] = useState(false);
  const warmAll = useValue("warm every card", () => !SHOT && !SETTLE && warmsAll(card.page), [card.page]);
  const warmable = near && onScreen && !small && !SETTLE && !SHOT;
  useEffect(() => {
    if (!warmable) {
      dropWarm(key);
      setGranted(false);
      return;
    }
    askWarm(
      key,
      () => {
        const bounds = editor.getShapePageBounds(shapeIdOf(card.page, card.id));
        const at = pointerAt.get() ?? editor.getViewportPageBounds().center;
        return bounds ? Math.hypot(bounds.center.x - at.x, bounds.center.y - at.y) : Infinity;
      },
      () => setGranted(true),
    );
  }, [warmable]);
  useEffect(() => () => dropWarm(key), []);
  useEffect(() => {
    if (near && !small) prefetch(src);
  }, [near, small, src]);
  const moving = useValue("board moving", () => boardMoving(editor), [editor]);
  const prominent = useValue(
    "large and in view",
    () => {
      const bounds = editor.getShapePageBounds(shapeIdOf(card.page, card.id));
      const view = editor.getViewportPageBounds();
      if (!bounds) return false;
      const seenW = Math.max(0, Math.min(bounds.maxX, view.maxX) - Math.max(bounds.minX, view.minX));
      const seenH = Math.max(0, Math.min(bounds.maxY, view.maxY) - Math.max(bounds.minY, view.minY));
      const seen = seenW * seenH;
      return seen >= bounds.w * bounds.h * SEEN_SHARE_OF_CARD && seen >= view.w * view.h * SCREEN_SHARE_KEPT_LIVE;
    },
    [card.page, card.id],
  );
  useEffect(() => {
    const element = host.current?.closest(".card") ?? host.current;
    if (!element) return;
    const enter = () => setHovering(true);
    const leave = () => setHovering(false);
    element.addEventListener("pointerenter", enter);
    element.addEventListener("pointerleave", leave);
    return () => {
      element.removeEventListener("pointerenter", enter);
      element.removeEventListener("pointerleave", leave);
    };
  }, []);
  const interacting = hovering || active || approaching;
  if (interacting) touched.current = true;
  const unmeasured = measuring && !card.fixed && !measured.has(`${key}|${src}`);
  const forcedLive = SHOT || SETTLE;
  const wanted = SETTLE || warmAll || (near && (forcedLive || broken || unmeasured || prominent || granted || (!small && interacting)));
  useEffect(() => {
    if (moving && !SETTLE) return;
    if (wanted) {
      const timer = setTimeout(() => setMounted(true), forcedLive || active || unmeasured || broken ? 0 : HOVER_DELAY);
      return () => clearTimeout(timer);
    }
    if (!mounted || prominent || granted || warmAll) return;
    const leaving = !near || small;
    const timer = setTimeout(
      () => {
        const frame = liveFrame();
        void askSnapshot(frame).then((answered) => {
          const png = answered ?? (captureFrame(frame, posterShown()) ?? lastView.current)?.toDataURL("image/png");
          lastView.current = null;
          if (png) snapshots.set(key, { src, png });
          touched.current = false;
          setLoaded(false);
          setMounted(false);
        });
      },
      leaving ? 0 : touched.current ? IDLE_AFTER_TOUCH : IDLE_AFTER_MEASURE,
    );
    return () => clearTimeout(timer);
  }, [wanted, mounted, near, small, prominent, active, unmeasured, broken, moving, granted, warmAll]);
  const kept = snapshots.get(key);
  const picture = kept?.src === src ? kept.png : `${BASE}/posters/${card.page}/${card.id}.png?v=${encodeURIComponent(src)}-${card.w}x${card.h}`;
  const showPoster = !forcedLive && !broken;
  return (
    <div ref={host} className="poster-host">
      {mounted ? (
        <HtmlFrame
          src={src}
          card={card}
          onHeight={(h) => {
            onHeight(h);
            clearTimeout(steady.current);
            steady.current = setTimeout(() => {
              measured.add(`${key}|${src}`);
              bump((n) => n + 1);
            }, MEASURE_STEADY);
          }}
          bound={card.bind}
          page={card.page}
          onLoaded={() => setLoaded(true)}
        />
      ) : null}
      {showPoster && near ? <img className={mounted && loaded ? "card-poster covered" : "card-poster"} src={picture} alt="" draggable={false} onError={() => setBroken(true)} /> : null}
    </div>
  );
}

/** A clear cover over a frame from another site, which keeps the wheel for the board until the card is clicked. */
function Shield({ cardKey: key }: { cardKey: string }) {
  const active = useValue("active", () => activeCard.get() === key, [key]);
  if (active) return null;
  return <div className="frame-shield" onPointerDown={() => activeCard.set(key)} />;
}

function TableView({ output }: { output: Extract<CardOutput, { table: unknown }> }) {
  return (
    <div className="card-table">
      <table>
        <thead>
          <tr>
            {output.table.columns.map((column) => (
              <th key={column}>{column}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {output.table.rows.map((row, i) => (
            <tr key={i}>
              {row.map((cell, j) => (
                <td key={j}>{cell ?? ""}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** What the card body shows, and the height it needs (or null when its height is its own: charts, PDFs). */
function Body({ card, width, onHeight }: { card: Card; width: number; onHeight: (h: number | null) => void }) {
  const key = cardKey(card.page, card.id);
  const state = useValue("card state", () => cardStates.get()[key], [key]);
  const ratio = (w: number, h: number) => onHeight(w && h ? (width * h) / w : null);
  if (card.cite) return <PaperView card={card} onHeight={onHeight} />;
  if (card.embed) {
    const source = embedSource(card.embed);
    if (source === null) {
      const name = card.embed.split("/").pop()!;
      const src = `${BASE}/embed/${card.page}/${card.id}/${encodeURIComponent(name)}?v=${card.version ?? 0}`;
      const extension = name.split(".").pop()!.toLowerCase();
      if (extension === "html" || extension === "htm") return <PosterFrame src={src} card={card} onHeight={onHeight} />;
      if (["png", "jpg", "jpeg", "gif", "webp", "svg"].includes(extension))
        return <img className="card-image" src={src} draggable={false} onLoad={(e) => ratio(e.currentTarget.naturalWidth, e.currentTarget.naturalHeight)} />;
      if (["mp4", "webm"].includes(extension)) return <video className="card-image" src={src} controls onLoadedMetadata={(e) => ratio(e.currentTarget.videoWidth, e.currentTarget.videoHeight)} />;
      return (
        <>
          <iframe className="card-frame" src={src} aria-label={name} />
          <Shield cardKey={key} />
        </>
      );
    }
    if (source !== card.embed || /\.pdf($|\?)/i.test(source)) {
      if (source !== card.embed) onHeightOnce(onHeight, (width * 9) / 16);
      return (
        <>
          <iframe className="card-frame" src={source} allow="autoplay; encrypted-media; picture-in-picture; fullscreen" allowFullScreen aria-label={card.title || card.id} />
          <Shield cardKey={key} />
        </>
      );
    }
    return <LinkPreview url={card.embed} onHeight={onHeight} />;
  }
  if (!state) return <div className="card-empty">waiting</div>;
  const output = state.output;
  const base = state.base ? PREFIX + state.base : null;
  return (
    <>
      {output && base && "html" in output ? <PosterFrame src={`${base}${output.html}?run=${state.run ?? 0}`} card={card} onHeight={onHeight} /> : null}
      {output && base && "image" in output ? <img className="card-image" src={`${base}${output.image}?run=${state.run ?? 0}`} draggable={false} onLoad={(e) => ratio(e.currentTarget.naturalWidth, e.currentTarget.naturalHeight)} /> : null}
      {output && "chart" in output ? <ChartView spec={output.chart} page={card.page} /> : null}
      {output && "table" in output ? <MeasuredTable output={output} onHeight={onHeight} /> : null}
      {!output && !state.error ? <div className="card-empty">{state.running ? "running" : "waiting"}</div> : null}
      {state.error ? <pre className="card-error">{state.error}</pre> : null}
    </>
  );
}

function onHeightOnce(onHeight: (h: number | null) => void, h: number) {
  queueMicrotask(() => onHeight(h));
}

function MeasuredTable({ output, onHeight }: { output: Extract<CardOutput, { table: unknown }>; onHeight: (h: number | null) => void }) {
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const table = box.current?.querySelector("table");
    if (table) onHeight(table.offsetHeight);
  }, [output]);
  return (
    <div ref={box} className="card-table-wrap">
      <TableView output={output} />
    </div>
  );
}

function LinkPreview({ url, onHeight }: { url: string; onHeight: (h: number | null) => void }) {
  const [shown, setShown] = useState<Preview | null>(null);
  const box = useRef<HTMLAnchorElement>(null);
  useEffect(() => {
    void preview(url).then(setShown).catch(() => undefined);
  }, [url]);
  useLayoutEffect(() => {
    if (box.current) onHeight(box.current.offsetHeight);
  }, [shown]);
  return (
    <a ref={box} className="link-preview" href={url} target="_blank" rel="noopener">
      {shown?.image ? <img src={shown.image} alt="" draggable={false} onLoad={() => box.current && onHeight(box.current.offsetHeight)} /> : null}
      <span className="link-preview-site">{shown?.site ?? new URL(url).hostname}</span>
      <span className="link-preview-title">{shown?.title ?? url}</span>
      {shown?.description ? <span className="link-preview-text">{shown.description}</span> : null}
    </a>
  );
}

/** A paper card: the full reference, with its DOI and, when the library holds it, its PDF. */
function PaperView({ card, onHeight }: { card: Card; onHeight: (h: number | null) => void }) {
  const [found, setFound] = useState<Citation | null>(null);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    void citations([card.cite!]).then((all) => setFound(all[card.cite!] ?? null));
  }, [card.cite]);
  useLayoutEffect(() => {
    if (box.current) onHeight(box.current.offsetHeight);
  }, [found]);
  return (
    <div ref={box} className="paper">
      {!found ? <div className="card-empty">looking up {card.cite}</div> : null}
      {found && !found.ok ? <div className="cite-missing">{card.cite}: {found.error}</div> : null}
      {found?.ok ? <div className="cite-reference" dangerouslySetInnerHTML={{ __html: found.reference ?? "" }} /> : null}
      {found?.ok ? (
        <div className="cite-actions">
          {found.pdf ? (
            <a className="cite-action" href={BASE + found.pdf} target="_blank" rel="noopener">
              Open PDF
            </a>
          ) : null}
          {found.url ? (
            <a className="cite-action" href={found.url} target="_blank" rel="noopener">
              {found.doi ? "DOI" : "Source"}
            </a>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

/** A unique card id from words, on a page. */
export function freeId(page: string, words: string): string {
  const taken = new Set(board.get()?.pages.find((p) => p.id === page)?.cards.map((c) => c.id) ?? []);
  const base = words.toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "card";
  let id = base;
  for (let n = 2; taken.has(id); n++) id = `${base}-${n}`;
  return id;
}

function placePaper(card: Card, key: string): void {
  void addCard(card.page, { id: freeId(card.page, key.replace(/^(doi|pb|arxiv|pmid):/, "paper-")), cite: key, rightOf: card.id, w: 420, h: 120 });
}

/** A text block: its Markdown, or, while tldraw has it in editing (double-click), a box to type in. What was typed is saved when editing ends: Escape, or a click elsewhere. */
function TextView({ shape, card }: { shape: CardShape; card: Card }) {
  const editor = useEditor();
  const editing = useValue("editing", () => editor.getEditingShapeId() === shape.id, [editor, shape.id]);
  const filled = useValue("filled", () => (card?.text ? fillValues(card.text, (ref) => cardStates.get()[ref.includes("/") ? ref : cardKey(card.page, ref)]?.values).text : ""), [card?.text, card?.page]);
  const box = useRef<HTMLTextAreaElement>(null);
  const words = useRef<HTMLDivElement>(null);
  const draft = useRef(card.text ?? "");
  const [shown, setShown] = useState(card.text ?? "");
  const [height, setHeight] = useState<number | null>(null);
  useFit(card, () => height, 0, [height]);
  useEffect(() => {
    if (editing) {
      draft.current = card.text ?? "";
      setShown(draft.current);
      const frame = requestAnimationFrame(() => {
        box.current?.focus();
        box.current?.setSelectionRange(draft.current.length, draft.current.length);
      });
      return () => cancelAnimationFrame(frame);
    }
    if (draft.current !== (card.text ?? "") && !card.source) {
      const text = draft.current;
      const before = card.text ?? "";
      const current = board.get();
      if (current)
        board.set({ ...current, pages: current.pages.map((p) => (p.id === card.page ? { ...p, cards: p.cards.map((c) => (c.id === card.id ? { ...c, text } : c)) } : p)) });
      void saveCard(card.page, card.id, { text });
      pushUndo({ undo: () => void saveCard(card.page, card.id, { text: before, from: "undo" }), redo: () => void saveCard(card.page, card.id, { text, from: "undo" }) });
    }
    return undefined;
  }, [editing]);
  const measure = () => {
    if (words.current) setHeight(words.current.offsetHeight);
  };
  return (
    <HTMLContainer className={`text-card${editing ? " editing" : ""}${card.code !== undefined ? " code-card" : ""}`} style={{ width: shape.props.w, height: shape.props.h }}>
      {editing ? (
        <textarea
          ref={box}
          autoFocus
          className="text-edit"
          value={shown}
          onChange={(e) => {
            draft.current = e.target.value;
            setShown(e.target.value);
          }}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === "Escape") editor.setEditingShape(null);
          }}
          onPointerDown={(e) => e.stopPropagation()}
        />
      ) : (
        <div ref={words} className="text-words">
          {card.code !== undefined ? (
            <CodeView code={card.text ?? ""} language={card.code} caption={card.title || (card.source ? card.source.split("/").pop()! : card.code)} onRendered={measure} onPress={() => editor.selectNone()} />
          ) : card.text ? (
            <MarkdownView text={filled} onFollow={(target) => followLink(editor, target)} onPlace={READ_ONLY ? null : (key) => placePaper(card, key)} onRendered={measure} />
          ) : (
            <span className="card-empty">Double-click to write</span>
          )}
          {card.link ? <LinkButton editor={editor} link={card.link} floating /> : null}
        </div>
      )}
    </HTMLContainer>
  );
}

/** A control card: the variable's slider or select, wherever it was placed. Drag it by its name. */
function ControlView({ shape, card }: { shape: CardShape; card: Card }) {
  const variable = useValue("variable", () => board.get()?.pages.find((p) => p.id === card.page)?.variables[card.control!], [card.page, card.control]);
  return (
    <HTMLContainer className="control-card" style={{ width: shape.props.w, height: shape.props.h }}>
      {variable ? <Control page={card.page} name={card.control!} variable={variable} /> : <span className="card-failed">no variable {card.control}</span>}
    </HTMLContainer>
  );
}

/**
 * A click that was not the end of a drag: the pointer came up less than 4 px from where it went down. tldraw captures
 * the pointer on the canvas, so the element never gets its own click; the pointer-up is caught on the window instead.
 */
function useClick(action: () => void) {
  return {
    onPointerDown: (e: React.PointerEvent) => {
      if (e.button !== 0) return;
      const start = { x: e.clientX, y: e.clientY };
      const onUp = (up: PointerEvent) => {
        removeEventListener("pointerup", onUp, true);
        if (Math.hypot(up.clientX - start.x, up.clientY - start.y) < 4) action();
      };
      addEventListener("pointerup", onUp, true);
    },
  };
}

function ButtonView({ shape, card }: { shape: CardShape; card: Card }) {
  const editor = useEditor();
  const click = useClick(() => followLink(editor, card.link!));
  return (
    <HTMLContainer className="button-card" style={{ width: shape.props.w, height: shape.props.h }}>
      <div className="button-face" role="link" aria-label={card.button} {...click}>
        <MathText text={card.button!} />
      </div>
    </HTMLContainer>
  );
}

function SectionView({ shape, card }: { shape: CardShape; card: Card }) {
  return (
    <HTMLContainer className="section-card" style={{ width: shape.props.w, height: shape.props.h }}>
      <div className="section-title">
        <MathText text={card.title || card.id} />
      </div>
    </HTMLContainer>
  );
}

function LinkButton({ editor, link, floating }: { editor: Editor; link: string; floating?: boolean }) {
  return (
    <button
      type="button"
      className={floating ? "card-link floating" : "card-link"}
      aria-label={`Go to ${link}`}
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => {
        e.stopPropagation();
        followLink(editor, link);
      }}
    >
      <Link2 size={13} strokeWidth={1.8} />
    </button>
  );
}

/** Lift a card's shape over its neighbours while its popout is open. */
function useLifted(element: HTMLElement | null, lifted: boolean) {
  useEffect(() => {
    const shape = element?.closest<HTMLElement>(".tl-shape");
    if (!shape) return;
    const before = shape.style.zIndex;
    if (lifted) shape.style.zIndex = "100000";
    return () => {
      shape.style.zIndex = before;
    };
  }, [element, lifted]);
}

/** A card with a title bar and a body: script outputs, embeds, papers; collapsed, the body opens as a popout below the title. */
function FramedView({ shape, card }: { shape: CardShape; card: Card }) {
  const editor = useEditor();
  const key = cardKey(card.page, card.id);
  const state = useValue("card state", () => cardStates.get()[key], [key]);
  const active = useValue("active", () => activeCard.get() === key, [key]);
  const open = useValue("open", () => openPopouts.get().includes(key), [key]);
  const figure = useValue("figure", () => figureNumber(board.get(), card.page, card.id), [card.page, card.id]);
  const [content, setContent] = useState<number | null>(null);
  const container = useRef<HTMLDivElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const collapsed = !!card.collapsed;
  const paper = useValue("paper", () => board.get()?.look === "paper", []);
  const chrome = collapsed ? 0 : TITLE_BAR + (paper ? 0 : 3);
  useFit(card, () => content, chrome, [content]);
  useLifted(container.current, open);
  const [citeTitle, setCiteTitle] = useState<string | null>(null);
  useEffect(() => {
    if (card.cite && !card.title) void citations([card.cite]).then((all) => setCiteTitle(all[card.cite!]?.short ?? null));
  }, [card.cite, card.title]);
  const toggle = () => openPopouts.set(open ? openPopouts.get().filter((k) => k !== key) : [...openPopouts.get(), key]);
  const click = useClick(() => collapsed && toggle());
  useEffect(() => {
    const element = body.current;
    if (!element) return;
    const onWheel = (event: WheelEvent) => {
      if (activeCard.get() === key) event.stopPropagation();
    };
    element.addEventListener("wheel", onWheel, { passive: true });
    return () => element.removeEventListener("wheel", onWheel);
  }, [open, collapsed]);
  useEffect(() => {
    if (!open) return;
    const close = (event: Event) => {
      if (event instanceof KeyboardEvent && event.key !== "Escape") return;
      if (event instanceof PointerEvent && container.current?.contains(event.target as Node)) return;
      openPopouts.set(openPopouts.get().filter((k) => k !== key));
    };
    addEventListener("keydown", close, true);
    addEventListener("pointerdown", close, true);
    return () => {
      removeEventListener("keydown", close, true);
      removeEventListener("pointerdown", close, true);
    };
  }, [open]);
  const bodyBox = (
    <div ref={body} className={collapsed ? "card-body popout pane" : "card-body"} style={collapsed ? { height: card.h } : undefined} onPointerDown={(e) => e.button !== 2 && (e.stopPropagation(), activeCard.set(key))}>
      <Body card={card} width={shape.props.w - (paper ? 0 : 2)} onHeight={setContent} />
    </div>
  );
  return (
    <HTMLContainer className={`card${active ? " active" : ""}${collapsed ? " collapsed" : ""}${open ? " open" : ""}${!collapsed && !card.fixed && content !== null && content + chrome > card.h + 2 ? " cut-off" : ""}`} data-card={card.id} style={{ width: shape.props.w, height: shape.props.h }}>
      <div ref={container} className="card-inner">
        <div className="card-title" style={{ height: TITLE_BAR }} {...click}>
          {card.step ? <span className="card-step">{card.step}</span> : null}
          {figure !== null ? <span className="card-figure">Fig. {figure}.</span> : null}
          <MathText className="card-title-text" text={card.title || citeTitle || card.id} />
          {state?.running ? <span className="card-running">running</span> : null}
          {state?.error ? <span className="card-failed">failed</span> : null}
          {card.link ? <LinkButton editor={editor} link={card.link} /> : null}
          {collapsed ? <ChevronDown className="card-chevron" size={14} strokeWidth={1.8} aria-hidden /> : null}
        </div>
        {!collapsed || open ? bodyBox : null}
      </div>
    </HTMLContainer>
  );
}

function CardView({ shape }: { shape: CardShape }) {
  const { page, card: id } = shape.props;
  const card = useValue("card", () => findCard(page, id), [page, id]);
  if (!card) return null;
  if (card.text !== undefined) return <TextView shape={shape} card={card} />;
  if (card.control !== undefined) return <ControlView shape={shape} card={card} />;
  if (card.button !== undefined) return <ButtonView shape={shape} card={card} />;
  if (card.section) return <SectionView shape={shape} card={card} />;
  return <FramedView shape={shape} card={card} />;
}

export class CardShapeUtil extends BaseBoxShapeUtil<CardShape> {
  static override type = CARD;
  static override props: RecordProps<CardShape> = { w: T.number, h: T.number, page: T.string, card: T.string };

  override getDefaultProps(): CardShape["props"] {
    return { w: 400, h: 300, page: "", card: "" };
  }

  override canEdit(shape: CardShape) {
    const card = findCard(shape.props.page, shape.props.card);
    return !READ_ONLY && card?.text !== undefined && !card.source;
  }

  override onDoubleClick(shape: CardShape) {
    if (enterGroup(this.editor, shape)) return { id: shape.id, type: CARD as typeof CARD };
  }

  override canCull() {
    return !SETTLING;
  }

  override canBind() {
    return true;
  }

  override isAspectRatioLocked() {
    return false;
  }

  /** On a grid board a dragged card's left edge follows the column lines and its top the rows (a page laid out by threads places its own cards). */
  override onTranslate(_initial: CardShape, current: CardShape) {
    const grid = gridFor(current.props.page);
    if (!grid) return;
    return { ...current, x: columnX(grid, columnAt(grid, current.x)), y: toRow(grid, current.y) };
  }

  override onResize(shape: CardShape, info: TLResizeInfo<CardShape>) {
    const resized = resizeBox(shape, info);
    const grid = gridFor(shape.props.page);
    if (!grid) return resized;
    const right = resized.x + resized.props.w;
    const x = columnX(grid, columnAt(grid, resized.x));
    const w = spanWidth(grid, spanOf(grid, info.handle.includes("left") ? right - x : resized.props.w));
    const bottom = resized.y + resized.props.h;
    const y = toRow(grid, resized.y);
    const h = Math.max(grid.row, toRow(grid, info.handle.includes("top") ? bottom - y : resized.props.h));
    return { ...resized, x: info.handle.includes("left") ? x : resized.x, y, props: { ...resized.props, w, h } };
  }

  override component(shape: CardShape) {
    return <CardView shape={shape} />;
  }

  override getIndicatorPath(shape: CardShape) {
    const path = new Path2D();
    path.roundRect(0, 0, shape.props.w, shape.props.h, 8);
    return path;
  }
}
