/**
 * Region comments, after folio's: press Comment, drag a box over the cards, write a message. The server records the
 * cards the box covers and a screenshot of it; agents read it with `tabula watch` and answer in the thread; only the
 * user resolves.
 */
import { Check, MessagesSquare } from "lucide-react";
import { useState } from "react";
import { useEditor, useValue, type Editor } from "tldraw";
import { addComment, comments, replyComment, resolveComment, tool, type BoardComment } from "./model";

const currentPage = (editor: Editor) => editor.getCurrentPageId().slice("page:".length);

type Box = [number, number, number, number];

/** Drawn in front of the canvas: the current page's comment boxes, and the box being drawn. */
export function CommentLayer() {
  const editor = useEditor();
  const active = useValue("commenting", () => tool.get() === "comment", []);
  const all = useValue(comments);
  const page = useValue("page", () => currentPage(editor), [editor]);
  useValue("camera", () => editor.getCamera(), [editor]);
  const [start, setStart] = useState<[number, number] | null>(null);
  const [box, setBox] = useState<Box | null>(null);
  const [text, setText] = useState("");
  const toPage = (event: React.PointerEvent) => editor.screenToPage({ x: event.clientX, y: event.clientY });
  const screenBox = ([x, y, w, h]: Box) => {
    const a = editor.pageToViewport({ x, y });
    const b = editor.pageToViewport({ x: x + w, y: y + h });
    return { left: a.x, top: a.y, width: b.x - a.x, height: b.y - a.y };
  };
  const send = async () => {
    if (box && text.trim()) await addComment(page, box, text.trim());
    setBox(null);
    setText("");
    tool.set("select");
  };
  const shown: BoardComment[] = [];
  for (const comment of all) if (comment.page === page && comment.status !== "resolved") shown.push(comment);
  return (
    <div className="comment-layer">
      {shown.map((comment, index) => (
        <div key={comment.id} className={`comment-box ${comment.status}`} style={screenBox(comment.region)}>
          <span className="comment-tag">{index + 1}</span>
        </div>
      ))}
      {active ? (
        <div
          className="comment-capture"
          onPointerDown={(event) => {
            event.stopPropagation();
            const at = toPage(event);
            setStart([at.x, at.y]);
            setBox(null);
          }}
          onPointerMove={(event) => {
            if (!start) return;
            const at = toPage(event);
            setBox([Math.min(start[0], at.x), Math.min(start[1], at.y), Math.abs(at.x - start[0]), Math.abs(at.y - start[1])]);
          }}
          onPointerUp={() => setStart(null)}
        />
      ) : null}
      {active && box && box[2] > 4 && box[3] > 4 ? (
        <>
          <div className="comment-box drawing" style={screenBox(box)} />
          <div className="composer" style={{ left: screenBox(box).left, top: screenBox(box).top + screenBox(box).height + 8 }} onPointerDown={(e) => e.stopPropagation()}>
            <textarea
              autoFocus
              value={text}
              placeholder="Comment; Enter sends, Esc discards"
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  void send();
                }
                if (e.key === "Escape") {
                  setBox(null);
                  setText("");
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

function Thread({ comment, number }: { comment: BoardComment; number: number }) {
  const [reply, setReply] = useState("");
  return (
    <div className={`thread ${comment.status}`}>
      <div className="thread-head">
        <span className="comment-tag">{number}</span>
        <span className="thread-status">{comment.status === "open" ? "waiting for an agent" : comment.status === "answered" ? "answered" : "resolved"}</span>
        <span className="thread-cards">{comment.cards.join(", ")}</span>
        {comment.status !== "resolved" ? (
          <button className="icon-button" aria-label="Resolve" data-tip="Resolve" onClick={() => void resolveComment(comment.id)}>
            <Check size={15} strokeWidth={1.75} />
          </button>
        ) : null}
      </div>
      {comment.thread.map((message, i) => (
        <div key={i} className={message.author === "user" ? "message mine" : "message"}>
          <div className="message-author">{message.author}</div>
          <div>{message.text}</div>
          {message.shot ? <img className="message-shot" src={`/comments/${comment.id}/${message.shot}`} /> : null}
        </div>
      ))}
      {comment.status !== "resolved" ? (
        <input
          className="reply"
          value={reply}
          placeholder="Reply"
          onChange={(e) => setReply(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && reply.trim()) {
              void replyComment(comment.id, reply.trim());
              setReply("");
            }
          }}
        />
      ) : null}
    </div>
  );
}

export function CommentsPanel({ editor }: { editor: Editor }) {
  const active = useValue("commenting", () => tool.get() === "comment", []);
  const all = useValue(comments);
  const page = useValue("page", () => currentPage(editor), [editor]);
  const [open, setOpen] = useState(false);
  const here: BoardComment[] = [];
  for (const comment of all) if (comment.page === page && comment.status !== "resolved") here.push(comment);
  return (
    <div className="comments">
      <button className="pill pane threads-toggle" aria-pressed={open} onClick={() => setOpen(!open)}>
        <MessagesSquare size={15} strokeWidth={1.75} />
        Comments
        {here.length ? <span className="count">{here.length}</span> : null}
      </button>
      {open ? (
        <div className="threads pane">
          {here.length === 0 ? <div className="empty-note">No open comments on this page. Choose the comment tool (C) and drag a box over the cards to start one.</div> : null}
          {here.map((comment, index) => (
            <Thread key={comment.id} comment={comment} number={index + 1} />
          ))}
        </div>
      ) : null}
    </div>
  );
}
