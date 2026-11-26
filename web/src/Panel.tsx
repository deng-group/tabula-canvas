/**
 * The right panel, after folio's: one pane on the right, opened and shut by the panel button in the top-right corner
 * (remembered per browser), as wide as its inner edge is dragged, tabs at the foot.
 *
 * Comments: the current page's comments that are not done, in the order agents work them, each showing its first
 * message. Pressing a card opens it: the rest of the thread, the screenshot, the reply bar, and its box on the canvas.
 *
 * Board: every comment of the board as a task, after folio's board: Queue (the agent's turn, top first), Answered
 * (the user's turn), Held (parked; agents leave it), Done. Dragging within Queue sets its order; dragging to another
 * column parks, releases, resolves or reopens it.
 */
import { closestCorners, DndContext, DragOverlay, PointerSensor, useDroppable, useSensor, useSensors, type DragEndEvent, type DragStartEvent } from "@dnd-kit/core";
import { SortableContext, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { Check, ChevronRight, KanbanSquare, Copy, Lock, LockOpen, MessageSquare, PanelRight, Settings2 } from "lucide-react";
import { CommentInput } from "./CommentInput";
import { useEffect, useRef, useState } from "react";
import { useValue, type Editor } from "tldraw";
import { addComment, BASE, board, comments, moveComment, openComment, rankOf, READ_ONLY, replyComment, resolveComment, say, type BoardComment, type CommentStatus, copyPageReference, setSmartGesture, setViewOnly, setWarmAll, smartGestures, viewOnly, warmsAll } from "./model";

/** The panel's settings: a button in its head opening a popover of options for the page in view. */
function Settings({ page }: { page: string }) {
  const [open, setOpen] = useState(false);
  const warm = useValue("warm every card", () => warmsAll(page), [page]);
  const gestures = useValue(smartGestures);
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (event: Event) => {
      if (event instanceof KeyboardEvent && event.key !== "Escape") return;
      if (event instanceof PointerEvent && root.current?.contains(event.target as Node)) return;
      setOpen(false);
    };
    addEventListener("pointerdown", close, true);
    addEventListener("keydown", close, true);
    return () => {
      removeEventListener("pointerdown", close, true);
      removeEventListener("keydown", close, true);
    };
  }, [open]);
  return (
    <div ref={root} className="panel-settings">
      <button className="icon-button small" aria-label="Settings" aria-expanded={open} onClick={() => setOpen(!open)}>
        <Settings2 size={15} strokeWidth={1.75} />
      </button>
      {open ? (
        <div className="settings-popover pane" role="dialog" aria-label="Settings">
          <label className="settings-row">
            <span className="settings-text">
              <span className="settings-name">Warm up every card on this page</span>
              <span className="settings-note">On by default: every viewer stays live, on screen or not. Off: cards wake as they come into view or near the pointer, and sleep after. A page of many WebGL viewers may pass the browser's limit of about 16 live ones.</span>
            </span>
            <input type="checkbox" role="switch" className="switch" aria-label="Warm up every card on this page" checked={warm} onChange={(event) => setWarmAll(page, event.currentTarget.checked)} />
          </label>
          <label className="settings-row">
            <span className="settings-text">
              <span className="settings-name">Smart cards keep the wheel and pinch</span>
              <span className="settings-note">Over a viewer's drawing the wheel zooms the structure. Off: it moves the board, unless the card is clicked into.</span>
            </span>
            <input type="checkbox" role="switch" className="switch" aria-label="Smart cards keep the wheel and pinch" checked={gestures.wheel} onChange={(event) => setSmartGesture("wheel", event.currentTarget.checked)} />
          </label>
          <label className="settings-row">
            <span className="settings-text">
              <span className="settings-name">Smart cards keep the right-button drag</span>
              <span className="settings-note">Over a viewer's drawing a right-button drag pans the structure. Off: it pans the board.</span>
            </span>
            <input type="checkbox" role="switch" className="switch" aria-label="Smart cards keep the right-button drag" checked={gestures.right} onChange={(event) => setSmartGesture("right", event.currentTarget.checked)} />
          </label>
        </div>
      ) : null}
    </div>
  );
}

const OPEN_KEY = "tabula.panel";
const WIDTH_KEY = "tabula.panel.width";
const MIN_W = 280;
const MAX_W = 560;

function stored(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function store(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    return;
  }
}

const ORDER: Record<CommentStatus, number> = { open: 0, answered: 1, held: 2, resolved: 3 };

const STATUS_WORDS: Record<CommentStatus, string> = { open: "Waiting for an agent", answered: "Answered", held: "Held", resolved: "Done" };

function age(at: string): string {
  const minutes = Math.round((Date.now() - Date.parse(at)) / 60000);
  if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.round(minutes / 60);
  return hours < 24 ? `${hours} h` : `${Math.round(hours / 24)} d`;
}

/** Open a comment: its page, its box on the canvas, the camera on the box when it is off screen. */
function show(editor: Editor, comment: BoardComment): void {
  if (openComment.get() === comment.id) {
    openComment.set(null);
    return;
  }
  openComment.set(comment.id);
  if (editor.getCurrentPageId() !== `page:${comment.page}`) editor.setCurrentPage(`page:${comment.page}` as never);
  if (!comment.region) return;
  const [x, y, w, h] = comment.region;
  const view = editor.getViewportPageBounds();
  const inside = x >= view.minX && y >= view.minY && x + w <= view.maxX && y + h <= view.maxY;
  if (!inside) editor.centerOnPoint({ x: x + w / 2, y: y + h / 2 }, { animation: { duration: 200 } });
}

function Thread({ editor, comment }: { editor: Editor; comment: BoardComment }) {
  const open = useValue("open", () => openComment.get() === comment.id, [comment.id]);
  const first = comment.thread[0];
  const rest = comment.thread.slice(1);
  return (
    <article className={open ? "thread open" : "thread"} data-status={comment.status}>
      <div className="thread-press" role="button" tabIndex={0} aria-expanded={open} onClick={() => show(editor, comment)} onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && (e.preventDefault(), show(editor, comment))}>
        <div className="thread-head">
          <span className="thread-status">{STATUS_WORDS[comment.status]}</span>
          {comment.region ? null : <span className="thread-scope">whole page</span>}
          <span className="thread-age">{age(comment.updatedAt)}</span>
        </div>
        {first ? <div className="message mine">{first.text}</div> : null}
        {open && first?.shot ? <img className="message-shot" src={`${BASE}/comments/${comment.id}/${first.shot}`} alt="The commented region when it was written" /> : null}
        {open
          ? rest.map((message, i) => (
              <div key={i} className={message.author === "user" ? "message mine" : "message"}>
                <div className="message-author">{message.author}</div>
                <div>{message.text}</div>
              </div>
            ))
          : null}
      </div>
      {comment.status !== "resolved" && !READ_ONLY ? (
        <button className="icon-button small thread-resolve" aria-label="Resolve" data-tip="Resolve" onClick={() => void resolveComment(comment.id)}>
          <Check size={14} strokeWidth={1.75} />
        </button>
      ) : null}
      {open && comment.status !== "resolved" && !READ_ONLY ? (
        <CommentInput placeholder="Reply" label="Reply" onSend={(text) => replyComment(comment.id, text)} />
      ) : null}
    </article>
  );
}

function CommentsTab({ editor }: { editor: Editor }) {
  const all = useValue(comments);
  const page = useValue("page", () => editor.getCurrentPageId().slice("page:".length), [editor]);
  const here: BoardComment[] = [];
  for (const comment of all) if (comment.page === page && comment.status !== "resolved") here.push(comment);
  here.sort((a, b) => ORDER[a.status] - ORDER[b.status] || rankOf(a) - rankOf(b));
  return (
    <div className="comments-tab">
    <div className="thread-list">
      {here.length ? null : (
        <div className="empty-state">
          <span className="empty-state-glyph" aria-hidden>
            <MessageSquare size={16} strokeWidth={1.75} />
          </span>
          <span className="empty-state-line">
            {READ_ONLY
              ? "No open comments on this page."
              : "No open comments yet. Write one below, or press C and drag a box over the cards."}
          </span>
        </div>
      )}
      {here.map((comment) => (
        <Thread key={comment.id} editor={editor} comment={comment} />
      ))}
    </div>
    {READ_ONLY ? null : (
      <div className="comments-foot">
        <CommentInput placeholder="Comment on this page" label="Comment on this page" onSend={(text) => addComment(page, null, text, `${Date.now()}-${Math.random().toString(36).slice(2)}`)} />
      </div>
    )}
    </div>
  );
}

const COLUMNS: { status: CommentStatus; title: string; empty: string }[] = [
  { status: "open", title: "Queue", empty: "No task waits for an agent." },
  { status: "answered", title: "Answered", empty: "Nothing needs you." },
  { status: "held", title: "Held", empty: "Empty" },
  { status: "resolved", title: "Done", empty: "Empty" },
];

function columnCards(all: BoardComment[], status: CommentStatus): BoardComment[] {
  const cards: BoardComment[] = [];
  for (const comment of all) if (comment.status === status) cards.push(comment);
  if (status === "open") return cards.sort((a, b) => rankOf(a) - rankOf(b));
  return cards.sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
}

function TaskCard({ comment, pageTitle, lifted, onOpen }: { comment: BoardComment; pageTitle: string; lifted?: boolean; onOpen?: () => void }) {
  const last = comment.thread[comment.thread.length - 1];
  return (
    <div className={lifted ? "task lifted" : "task"} onClick={onOpen}>
      <div className="task-line">
        <span>{pageTitle}</span>
        <span className="thread-age">{age(comment.updatedAt)}</span>
      </div>
      {last ? (
        <div className="task-message">
          <span className="message-author">{last.author}</span> {last.text}
        </div>
      ) : null}
    </div>
  );
}

function SortableTask({ comment, pageTitle, onOpen }: { comment: BoardComment; pageTitle: string; onOpen: () => void }) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: comment.id, data: { status: comment.status } });
  return (
    <div ref={setNodeRef} style={{ transform: CSS.Transform.toString(transform), transition, opacity: isDragging ? 0 : 1 }} {...attributes} {...listeners}>
      <TaskCard comment={comment} pageTitle={pageTitle} onOpen={onOpen} />
    </div>
  );
}

/** A column, collapsed or expanded by its header (remembered per browser); a collapsed column still takes a dropped task. */
function Column({ status, title, empty, cards, pageTitles, onOpen }: { status: CommentStatus; title: string; empty: string; cards: BoardComment[]; pageTitles: Record<string, string>; onOpen: (c: BoardComment) => void }) {
  const { setNodeRef, isOver } = useDroppable({ id: `column:${status}`, data: { status } });
  const key = `tabula.column.${status}`;
  const [shut, setShut] = useState(() => stored(key) === "shut");
  const flip = () => {
    store(key, shut ? "open" : "shut");
    setShut(!shut);
  };
  return (
    <section ref={setNodeRef} className={isOver ? "column over" : "column"} aria-label={title}>
      <button className="column-head" aria-expanded={!shut} onClick={flip}>
        <ChevronRight className="column-chevron" size={14} strokeWidth={1.75} />
        <span>{title}</span>
      </button>
      {shut ? null : (
        <SortableContext items={cards.map((c) => c.id)} strategy={verticalListSortingStrategy}>
          {cards.length ? cards.map((comment) => <SortableTask key={comment.id} comment={comment} pageTitle={pageTitles[comment.page] ?? comment.page} onOpen={() => onOpen(comment)} />) : <div className="column-empty">{empty}</div>}
        </SortableContext>
      )}
    </section>
  );
}

function BoardTab({ editor, onOpen }: { editor: Editor; onOpen: () => void }) {
  const all = useValue(comments);
  const loaded = useValue(board);
  const [lifted, setLifted] = useState<BoardComment | null>(null);
  const pointer = useSensor(PointerSensor, { activationConstraint: { distance: 5 } });
  const sensors = useSensors(...(READ_ONLY ? [] : [pointer]));
  const pageTitles: Record<string, string> = {};
  for (const page of loaded?.pages ?? []) pageTitles[page.id] = page.title;
  const open = (comment: BoardComment) => {
    if (openComment.get() === comment.id) openComment.set(null);
    show(editor, comment);
    onOpen();
  };
  const start = (event: DragStartEvent) => setLifted(all.find((c) => c.id === event.active.id) ?? null);
  const end = (event: DragEndEvent) => {
    setLifted(null);
    const moved = all.find((c) => c.id === event.active.id);
    if (!moved || !event.over) return;
    const overStatus = (event.over.data.current?.status ?? event.over.data.current?.sortable?.containerId) as CommentStatus | undefined;
    const target = String(event.over.id).startsWith("column:") ? (String(event.over.id).slice("column:".length) as CommentStatus) : overStatus;
    if (!target) return;
    if (target !== "open") {
      if (target !== moved.status) void moveComment(moved.id, { status: target });
      return;
    }
    const queue = columnCards(all, "open").filter((c) => c.id !== moved.id);
    let index = queue.length;
    if (!String(event.over.id).startsWith("column:")) {
      const at = queue.findIndex((c) => c.id === event.over!.id);
      if (at >= 0) index = moved.status === "open" && columnCards(all, "open").findIndex((c) => c.id === moved.id) < columnCards(all, "open").findIndex((c) => c.id === event.over!.id) ? at + 1 : at;
    }
    const before = queue[index - 1];
    const after = queue[index];
    const rank = before && after ? (rankOf(before) + rankOf(after)) / 2 : before ? rankOf(before) + 1000 : after ? rankOf(after) - 1000 : Date.now();
    void moveComment(moved.id, moved.status === "open" ? { rank } : { status: "open", rank });
  };
  return (
    <DndContext sensors={sensors} collisionDetection={closestCorners} onDragStart={start} onDragEnd={end} onDragCancel={() => setLifted(null)}>
      <div className="columns">
        {COLUMNS.map((column) => (
          <Column key={column.status} {...column} cards={columnCards(all, column.status)} pageTitles={pageTitles} onOpen={open} />
        ))}
      </div>
      <DragOverlay dropAnimation={{ duration: 160 }}>{lifted ? <TaskCard comment={lifted} pageTitle={pageTitles[lifted.page] ?? lifted.page} lifted /> : null}</DragOverlay>
    </DndContext>
  );
}

export function Panel({ editor }: { editor: Editor }) {
  const [open, setOpen] = useState(() => stored(OPEN_KEY) === "open");
  const [width, setWidth] = useState(() => Math.min(MAX_W, Math.max(MIN_W, Number(stored(WIDTH_KEY)) || 340)));
  const [tab, setTab] = useState<"comments" | "board">("comments");
  const page = useValue("page", () => editor.getCurrentPageId().slice("page:".length), [editor]);
  const locked = useValue(viewOnly);
  const dragging = useRef(false);
  useEffect(() => {
    document.documentElement.style.setProperty("--panel-w", `${open ? width : 0}px`);
  }, [open, width]);
  useEffect(() => {
    if (openComment.get() && !open) openComment.set(null);
  }, [open]);
  const toggle = () => {
    store(OPEN_KEY, open ? "shut" : "open");
    setOpen(!open);
  };
  return (
    <>
      {READ_ONLY || !open ? null : (
        <button className={open ? "panel-lock" : "panel-lock shut"} aria-label="Read only" aria-pressed={locked} onClick={() => setViewOnly(!locked)}>
          {locked ? <Lock size={16} strokeWidth={1.75} /> : <LockOpen size={16} strokeWidth={1.75} />}
        </button>
      )}
      <button
        className={open ? "panel-copy" : "panel-copy shut"}
        aria-label="Copy page reference"
        onClick={() => {
          copyPageReference(page);
        }}
      >
        <Copy size={16} strokeWidth={1.75} />
      </button>
      <button className={open ? "panel-toggle" : "panel-toggle shut"} aria-label={open ? "Hide comments" : "Show comments"} aria-expanded={open} onClick={toggle}>
        <PanelRight size={16} strokeWidth={1.75} />
      </button>
      <aside className="side-panel pane" style={{ width, transform: open ? "none" : "translateX(calc(100% + 24px))", visibility: open ? "visible" : "hidden" }} aria-label="Comments">
        <header className="panel-head">
          <nav className="panel-tabs" role="tablist" aria-label="Comments view">
            <button role="tab" aria-selected={tab === "comments"} className="pill" onClick={() => setTab("comments")}>
              <MessageSquare size={14} strokeWidth={1.75} />
              Comments
            </button>
            <button role="tab" aria-selected={tab === "board"} className="pill" onClick={() => setTab("board")}>
              <KanbanSquare size={14} strokeWidth={1.75} />
              Board
            </button>
          </nav>
          <Settings page={page} />
        </header>
        <div className="panel-body">{tab === "comments" ? <CommentsTab editor={editor} /> : <BoardTab editor={editor} onOpen={() => setTab("comments")} />}</div>
      </aside>
      {open ? (
        <div
          className="rail-resizer"
          style={{ left: "auto", right: `calc(12px + ${width}px - 4px)` }}
          role="separator"
          aria-orientation="vertical"
          aria-label="Resize the comments panel"
          onPointerDown={(event) => {
            dragging.current = true;
            (event.target as HTMLElement).setPointerCapture(event.pointerId);
            document.documentElement.dataset.resizing = "";
          }}
          onPointerMove={(event) => {
            if (dragging.current) setWidth(Math.min(MAX_W, Math.max(MIN_W, window.innerWidth - event.clientX - 12)));
          }}
          onPointerUp={() => {
            dragging.current = false;
            delete document.documentElement.dataset.resizing;
            store(WIDTH_KEY, String(width));
          }}
        />
      ) : null}
    </>
  );
}
