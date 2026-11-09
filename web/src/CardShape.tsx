/**
 * The one shape on a tabula canvas: a card showing its script's output. The title bar drags it; the body belongs to
 * the output, so an HTML card's viewer takes the mouse. A card that names variables in `bind` gets their values
 * posted into its frame on load and on every change: `{"board": "variables", "values": {...}}`.
 */
import { useEffect, useRef, useState } from "react";
import { BaseBoxShapeUtil, HTMLContainer, T, useEditor, useValue, type RecordProps, type TLShape } from "tldraw";
import { ChartView } from "./Chart";
import { Control } from "./Controls";
import { board, cardKey, cardStates, PREFIX, READ_ONLY, saveCard, values, type Card, type CardOutput } from "./model";

export const CARD = "card";

declare module "tldraw" {
  export interface TLGlobalShapePropsMap {
    [CARD]: { w: number; h: number; page: string; card: string };
  }
}

export type CardShape = TLShape<typeof CARD>;

export const TITLE_BAR = 26;

function Output({ output, base, bound, page }: { output: CardOutput; base: string; bound: string[]; page: string }) {
  const frame = useRef<HTMLIFrameElement>(null);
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
  if ("chart" in output) return <ChartView spec={output.chart} page={page} />;
  if ("image" in output) return <img className="card-image" src={base + output.image} draggable={false} />;
  if ("html" in output)
    return <iframe ref={frame} className="card-frame" src={base + output.html} onLoad={post} sandbox="allow-scripts allow-downloads allow-popups allow-same-origin" />;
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

/**
 * Whether a wheel turn over a card should scroll something inside it rather than move the canvas: true when some
 * element between the target and the card body can still scroll in the wheel's direction. A wheel from an HTML card's
 * frame never moves the canvas: a browser hands the page a scroll the frame left alone (Safari does, and a viewer
 * that is not focused, such as cavitas in a frame, leaves plain scrolls alone), and the frame's area is the frame's. The listener is native and
 * on the card body, so it runs before tldraw's own wheel handler on the canvas, which would cancel the scroll.
 */
function scrollsInside(target: HTMLElement, body: HTMLElement, dx: number, dy: number): boolean {
  for (let at: HTMLElement | null = target; at && at !== body.parentElement; at = at.parentElement) {
    const style = getComputedStyle(at);
    const canY = /(auto|scroll)/.test(style.overflowY) && at.scrollHeight > at.clientHeight + 1;
    const canX = /(auto|scroll)/.test(style.overflowX) && at.scrollWidth > at.clientWidth + 1;
    if (canY && dy !== 0 && (dy < 0 ? at.scrollTop > 0 : at.scrollTop + at.clientHeight < at.scrollHeight - 1)) return true;
    if (canX && dx !== 0 && (dx < 0 ? at.scrollLeft > 0 : at.scrollLeft + at.clientWidth < at.scrollWidth - 1)) return true;
  }
  return false;
}

const findCard = (page: string, id: string): Card | undefined => board.get()?.pages.find((p) => p.id === page)?.cards.find((c) => c.id === id);

/** A text block: its words, or, while tldraw has it in editing (double-click), a box to type in. What was typed is saved when editing ends: Escape, or a click elsewhere. */
function TextView({ shape, card }: { shape: CardShape; card: Card }) {
  const editor = useEditor();
  const editing = useValue("editing", () => editor.getEditingShapeId() === shape.id, [editor, shape.id]);
  const box = useRef<HTMLTextAreaElement>(null);
  const draft = useRef(card.text ?? "");
  const [shown, setShown] = useState(card.text ?? "");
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
    if (draft.current !== (card.text ?? "")) {
      const text = draft.current;
      const current = board.get();
      if (current)
        board.set({ ...current, pages: current.pages.map((p) => (p.id === card.page ? { ...p, cards: p.cards.map((c) => (c.id === card.id ? { ...c, text } : c)) } : p)) });
      void saveCard(card.page, card.id, { text });
    }
    return undefined;
  }, [editing]);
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
        <div className="text-words">{card.text || <span className="card-empty">Double-click to write</span>}</div>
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

function CardView({ shape }: { shape: CardShape }) {
  const { page, card: id } = shape.props;
  const state = useValue("card state", () => cardStates.get()[cardKey(page, id)], [page, id]);
  const card = useValue("card", () => findCard(page, id), [page, id]);
  if (card && card.text !== undefined) return <TextView shape={shape} card={card} />;
  if (card && card.control !== undefined) return <ControlView shape={shape} card={card} />;
  const stop = (event: React.PointerEvent) => event.stopPropagation();
  const body = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const element = body.current;
    if (!element) return;
    const onWheel = (event: WheelEvent) => {
      if (event.target instanceof HTMLIFrameElement) return event.stopPropagation();
      if (event.ctrlKey || event.metaKey) return;
      if (scrollsInside(event.target as HTMLElement, element, event.deltaX, event.deltaY)) event.stopPropagation();
    };
    element.addEventListener("wheel", onWheel, { passive: true });
    return () => element.removeEventListener("wheel", onWheel);
  }, []);
  return (
    <HTMLContainer className="card" data-card={id} style={{ width: shape.props.w, height: shape.props.h }}>
      <div className="card-title" style={{ height: TITLE_BAR }}>
        <span>{card?.title || id}</span>
        {state?.running ? <span className="card-running">running</span> : null}
        {state?.error ? <span className="card-failed">failed</span> : null}
      </div>
      <div ref={body} className="card-body" onPointerDown={stop}>
        {state?.output && state.base ? <Output output={state.output} base={PREFIX + state.base} bound={card?.bind ?? []} page={page} /> : null}
        {!state?.output && !state?.error ? <div className="card-empty">{state?.running ? "running" : "waiting"}</div> : null}
        {state?.error ? <pre className="card-error">{state.error}</pre> : null}
      </div>
    </HTMLContainer>
  );
}

export class CardShapeUtil extends BaseBoxShapeUtil<CardShape> {
  static override type = CARD;
  static override props: RecordProps<CardShape> = { w: T.number, h: T.number, page: T.string, card: T.string };

  override getDefaultProps(): CardShape["props"] {
    return { w: 400, h: 300, page: "", card: "" };
  }

  override canEdit(shape: CardShape) {
    return !READ_ONLY && findCard(shape.props.page, shape.props.card)?.text !== undefined;
  }

  override canBind() {
    return false;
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
