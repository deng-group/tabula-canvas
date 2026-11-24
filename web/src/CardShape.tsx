/**
 * The one shape on a tabula canvas, a card, in its kinds: a script's output (HTML, image, table, chart), a text block in
 * Markdown, a control, an embed (a file or a web address: HTML, PDF, image, video, YouTube, a link preview), a button,
 * a section, a paper. The title bar drags a card; the body belongs to its content.
 *
 * The wheel and the pinch belong to the board: over any card they move and zoom the canvas, also over an HTML frame,
 * whose wheel events are passed up to the canvas. Clicking into a card hands it the wheel (a blue outline shows it)
 * until the pointer leaves the card or Escape is pressed; clicks always reach the content, so links and buttons work
 * at once. A frame from another site (YouTube, a PDF viewer) cannot pass its wheel up, so a clear shield lies over it
 * until it is clicked.
 *
 * A card takes the height of its content: the browser measures it and the server stores it and moves the cards below.
 * A card with `fixed` keeps its height; one whose content is cut off says so to the server, for `tabula check`.
 */
import { ChevronDown, Link2 } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { BaseBoxShapeUtil, HTMLContainer, T, useEditor, useValue, type Editor, type RecordProps, type TLShape } from "tldraw";
import { embedSource, fillValues } from "../../src/core/refs";
import { ChartView } from "./Chart";
import { Control } from "./Controls";
import { MarkdownView, MathText } from "./Markdown";
import { activeCard, addCard, searching, BASE, board, cardKey, figureNumber, cardStates, citations, fitCard, openPopouts, PREFIX, preview, READ_ONLY, reportOverflow, saveCard, values, type Card, type CardOutput, type Citation, type Preview } from "./model";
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

export const TITLE_BAR = 26;
export const COLLAPSED_H = 28;

const SHOT = new URLSearchParams(location.search).has("shot");
const SETTLE = new URLSearchParams(location.search).has("settle");
const measuring = !READ_ONLY && (!SHOT || SETTLE);

/** While the server measures every card headless (`tabula settle`), nothing is culled, so a card far off the screen is measured too. */
export const SETTLING = SETTLE;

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

/** Pass a same-site frame's wheel to the canvas unless its card is the active one, keep its scrolls from reaching the page, and make a click in it activate the card. */
function controlFrame(frame: HTMLIFrameElement, key: string): (() => void) | null {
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
    if (activeCard.get() === key) return;
    event.preventDefault();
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
  const onDown = () => activeCard.set(key);
  const onKey = (event: KeyboardEvent) => {
    if (event.key === "Escape") activeCard.set(null);
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
      event.preventDefault();
      searching.set(true);
    }
  };
  win.addEventListener("wheel", onWheel, { passive: false });
  win.addEventListener("pointerdown", onDown, true);
  win.addEventListener("keydown", onKey, true);
  return () => {
    try {
      win.removeEventListener("wheel", onWheel);
      win.removeEventListener("pointerdown", onDown, true);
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
function HtmlFrame({ src, card, onHeight, bound, page }: { src: string; card: Card; onHeight: (h: number) => void; bound: string[]; page: string }) {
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
        cleanup.current = controlFrame(element, key);
        post();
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
      if (extension === "html" || extension === "htm") return <HtmlFrame src={src} card={card} onHeight={onHeight} bound={card.bind} page={card.page} />;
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
      {output && base && "html" in output ? <HtmlFrame src={`${base}${output.html}?run=${state.run ?? 0}`} card={card} onHeight={onHeight} bound={card.bind} page={card.page} /> : null}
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
    <HTMLContainer className={editing ? "text-card editing" : "text-card"} style={{ width: shape.props.w, height: shape.props.h }}>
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
          {card.text ? <MarkdownView text={filled} onFollow={(target) => followLink(editor, target)} onPlace={READ_ONLY ? null : (key) => placePaper(card, key)} onRendered={measure} /> : <span className="card-empty">Double-click to write</span>}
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
    <div ref={body} className={collapsed ? "card-body popout pane" : "card-body"} style={collapsed ? { height: card.h } : undefined} onPointerDown={(e) => (e.stopPropagation(), activeCard.set(key))}>
      <Body card={card} width={shape.props.w - (paper ? 0 : 2)} onHeight={setContent} />
    </div>
  );
  return (
    <HTMLContainer className={`card${active ? " active" : ""}${collapsed ? " collapsed" : ""}${open ? " open" : ""}`} data-card={card.id} style={{ width: shape.props.w, height: shape.props.h }}>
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

  override component(shape: CardShape) {
    return <CardView shape={shape} />;
  }

  override getIndicatorPath(shape: CardShape) {
    const path = new Path2D();
    path.roundRect(0, 0, shape.props.w, shape.props.h, 8);
    return path;
  }
}
