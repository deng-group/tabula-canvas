/**
 * Comments on the canvas, after folio's: with the comment tool, drag a box over the cards, or click one card to take
 * the whole card, then write. The canvas draws only the comment opened in the panel, never the rest. A comment is
 * sent once: the composer locks while it sends, and the server answers a repeated send with the comment it made.
 */
import { useRef, useState } from "react";
import { useEditor, useValue, type Editor } from "tldraw";
import { CARD, type CardShape } from "./CardShape";
import { addComment, comments, openComment, tool } from "./model";

type Box = [number, number, number, number];

const CLICK_PX = 4;
const currentPage = (editor: Editor) => editor.getCurrentPageId().slice("page:".length);

/** The card under a page point, as a comment region: its whole box, and its id. */
function cardAt(editor: Editor, point: { x: number; y: number }): { box: Box; card: string } | null {
  const shape = editor.getShapeAtPoint(point, { hitInside: true, renderingOnly: true });
  if (!shape || shape.type !== CARD) return null;
  const card = shape as CardShape;
  return { box: [Math.round(card.x), Math.round(card.y), Math.round(card.props.w), Math.round(card.props.h)], card: card.props.card };
}

export function CommentLayer() {
  const editor = useEditor();
  const active = useValue("commenting", () => tool.get() === "comment", []);
  const opened = useValue("opened", () => {
    const id = openComment.get();
    return id ? comments.get().find((c) => c.id === id) ?? null : null;
  }, []);
  const page = useValue("page", () => currentPage(editor), [editor]);
  useValue("camera", () => editor.getCamera(), [editor]);
  const [start, setStart] = useState<{ x: number; y: number; sx: number; sy: number } | null>(null);
  const [box, setBox] = useState<Box | null>(null);
  const [picked, setPicked] = useState<string | null>(null);
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const lock = useRef(false);
  const toPage = (event: React.PointerEvent) => editor.screenToPage({ x: event.clientX, y: event.clientY });
  const screenBox = ([x, y, w, h]: Box) => {
    const a = editor.pageToViewport({ x, y });
    const b = editor.pageToViewport({ x: x + w, y: y + h });
    return { left: a.x, top: a.y, width: b.x - a.x, height: b.y - a.y };
  };
  const discard = () => {
    setBox(null);
    setPicked(null);
    setText("");
  };
  const send = async () => {
    if (lock.current || !box || !text.trim()) return;
    lock.current = true;
    setSending(true);
    const nonce = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    try {
      await addComment(page, box, text.trim(), nonce, picked ? [picked] : undefined);
      discard();
      tool.set("select");
    } finally {
      lock.current = false;
      setSending(false);
    }
  };
  return (
    <div className="comment-layer">
      {opened && opened.page === page ? <div className={`comment-box ${opened.status}`} style={screenBox(opened.region)} /> : null}
      {active ? (
        <div
          className="comment-capture"
          onPointerDown={(event) => {
            event.stopPropagation();
            if (sending) return;
            const at = toPage(event);
            setStart({ x: at.x, y: at.y, sx: event.clientX, sy: event.clientY });
            setBox(null);
            setPicked(null);
          }}
          onPointerMove={(event) => {
            if (!start) return;
            const at = toPage(event);
            setBox([Math.min(start.x, at.x), Math.min(start.y, at.y), Math.abs(at.x - start.x), Math.abs(at.y - start.y)]);
          }}
          onPointerUp={(event) => {
            if (start && Math.abs(event.clientX - start.sx) < CLICK_PX && Math.abs(event.clientY - start.sy) < CLICK_PX) {
              const hit = cardAt(editor, { x: start.x, y: start.y });
              setBox(hit?.box ?? null);
              setPicked(hit?.card ?? null);
            }
            setStart(null);
          }}
        />
      ) : null}
      {active && box && box[2] > 4 && box[3] > 4 ? (
        <>
          <div className="comment-box drawing" style={screenBox(box)} />
          <div className="composer" style={{ left: screenBox(box).left, top: screenBox(box).top + screenBox(box).height + 8 }} onPointerDown={(e) => e.stopPropagation()}>
            <textarea
              autoFocus
              value={text}
              disabled={sending}
              placeholder={sending ? "Sending" : "Comment; Enter sends, Esc discards"}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  void send();
                }
                if (e.key === "Escape") {
                  discard();
                  tool.set("select");
                }
              }}
            />
          </div>
        </>
      ) : null}
    </div>
  );
}
