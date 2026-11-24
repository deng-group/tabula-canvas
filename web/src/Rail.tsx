/**
 * The left rail, as folio's: a pane over the canvas listing the board's pages, shut or open by the panel button in
 * the top-left corner (remembered per browser), and as wide as its inner edge is dragged. A page is chosen by a click,
 * renamed by a double-click, added at the foot. Under the pages, the current page's variables, each with a button to
 * put its control on the canvas when it has none there.
 */
import { Check, House, Copy, PanelLeft, Plus, SlidersHorizontal, Trash2, X } from "lucide-react";
import { closestCenter, DndContext, PointerSensor, useSensor, useSensors, type DragEndEvent } from "@dnd-kit/core";
import { arrayMove, SortableContext, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { useEffect, useRef, useState } from "react";
import { useValue, type Editor } from "tldraw";
import { addControl, addPage, board, copyText, deletePage, movePage, READ_ONLY, renamePage, say, TOKEN, values, copyPageReference, viewOnly } from "./model";

const SLIDE = { duration: 200, easing: "cubic-bezier(0.16, 1, 0.3, 1)" };

const OPEN_KEY = "tabula.rail";
const WIDTH_KEY = "tabula.rail.width";
const MIN_W = 180;
const MAX_W = 420;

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

function slug(title: string, taken: string[]): string {
  let id = title.toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "") || "page";
  for (let n = 2; taken.includes(id); n++) id = `${id.replace(/-\d+$/, "")}-${n}`;
  return id;
}

function PageRow({ editor, id, title, current }: { editor: Editor; id: string; title: string; current: boolean }) {
  const [renaming, setRenaming] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [draft, setDraft] = useState(title);
  const locked = useValue(viewOnly);
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id, disabled: READ_ONLY || locked || renaming, transition: SLIDE });
  const place = { transform: transform ? CSS.Translate.toString({ ...transform, x: 0 }) : undefined, transition };
  const finish = () => {
    setRenaming(false);
    if (draft.trim() && draft.trim() !== title) void renamePage(id, draft.trim());
  };
  if (renaming)
    return (
      <input
        className="rail-input"
        autoFocus
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={finish}
        onKeyDown={(e) => {
          if (e.key === "Enter") finish();
          if (e.key === "Escape") setRenaming(false);
        }}
      />
    );
  const remove = () => {
    setConfirming(false);
    void deletePage(id);
  };
  return (
    <div ref={setNodeRef} style={place} className={isDragging ? "rail-row-wrap lifted" : "rail-row-wrap"} {...attributes} {...listeners} tabIndex={-1}>
      <button
        className="rail-row"
        aria-current={current ? "page" : undefined}
        onClick={() => editor.setCurrentPage(`page:${id}` as never)}
        onDoubleClick={() => {
          if (READ_ONLY || locked) return;
          setDraft(title);
          setRenaming(true);
        }}
      >
        <span className="rail-row-title">{title}</span>
      </button>
      {READ_ONLY ? null : confirming ? (
        <span className="confirm" role="group" aria-label={`Delete the page ${title}?`}>
          <button className="icon-button small" aria-label="Keep the page" onClick={() => setConfirming(false)}>
            <X size={14} strokeWidth={1.75} />
          </button>
          <button className="icon-button small danger-solid" aria-label="Delete the page" onClick={remove} autoFocus>
            <Check size={14} strokeWidth={1.75} />
          </button>
        </span>
      ) : (
        <>
          <button
            className="icon-button small rail-row-copy"
            aria-label="Copy page reference"
            data-tip="Copy page reference"
            onClick={() => {
              copyPageReference(id);
            }}
          >
            <Copy size={13} strokeWidth={1.75} />
          </button>
          {locked ? null : <button className="icon-button small rail-row-delete" aria-label={`Delete page ${title}`} onClick={() => setConfirming(true)}>
            <Trash2 size={13} strokeWidth={1.75} />
          </button>}
        </>
      )}
    </div>
  );
}

export function Rail({ editor }: { editor: Editor }) {
  const [open, setOpen] = useState(() => stored(OPEN_KEY) !== "shut");
  const [width, setWidth] = useState(() => Math.min(MAX_W, Math.max(MIN_W, Number(stored(WIDTH_KEY)) || 232)));
  const [adding, setAdding] = useState(false);
  const [title, setTitle] = useState("");
  const loaded = useValue(board);
  const currentPage = useValue("page", () => editor.getCurrentPageId().slice("page:".length), [editor]);
  const held = useValue(values);
  const locked = useValue(viewOnly);
  const dragging = useRef(false);
  const [order, setOrder] = useState<string[] | null>(null);
  const pointer = useSensor(PointerSensor, { activationConstraint: { distance: 4 } });
  const sensors = useSensors(...(READ_ONLY ? [] : [pointer]));
  useEffect(() => setOrder(null), [loaded]);
  const pages = loaded?.pages ?? [];
  const ids = order ?? pages.map((p) => p.id);
  const drop = ({ active, over }: DragEndEvent) => {
    if (!over || active.id === over.id) return;
    const moved = arrayMove(ids, ids.indexOf(String(active.id)), ids.indexOf(String(over.id)));
    setOrder(moved);
    void movePage(String(active.id), moved[moved.indexOf(String(active.id)) + 1] ?? null);
  };
  useEffect(() => {
    document.documentElement.style.setProperty("--rail-w", `${open ? width : 0}px`);
  }, [open, width]);
  const toggle = () => {
    store(OPEN_KEY, open ? "shut" : "open");
    setOpen(!open);
  };
  const add = () => {
    setAdding(false);
    const name = title.trim();
    setTitle("");
    if (!name || !loaded) return;
    const taken: string[] = [];
    for (const page of loaded.pages) taken.push(page.id);
    void addPage(slug(name, taken), name);
  };
  const resize = (event: React.PointerEvent) => {
    dragging.current = true;
    (event.target as HTMLElement).setPointerCapture(event.pointerId);
    document.documentElement.dataset.resizing = "";
  };
  const page = loaded?.pages.find((p) => p.id === currentPage);
  return (
    <>
      <button className={open ? "rail-toggle" : "rail-toggle shut"} aria-label={open ? "Hide pages" : "Show pages"} aria-expanded={open} onClick={toggle}>
        <PanelLeft size={16} strokeWidth={1.75} />
      </button>
      <aside className="rail pane" style={{ width, transform: open ? "none" : `translateX(calc(-100% - 24px))`, visibility: open ? "visible" : "hidden" }} aria-label="Pages">
        <header className="rail-head">
          <button className="icon-button rail-home" aria-label="Back to the workspace home" onClick={() => location.assign("/")}>
            <House size={16} strokeWidth={1.75} />
          </button>
          <button
            className="icon-button rail-home"
            aria-label="Copy board id"
            onClick={() => {
              void copyText(TOKEN ?? "");
              say(`Copied the board id ${TOKEN}`);
            }}
          >
            <Copy size={16} strokeWidth={1.75} />
          </button>
        </header>
        <h1 className="rail-title">{loaded?.title}</h1>
        <div className="rail-section">
          <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={drop}>
            <SortableContext items={ids} strategy={verticalListSortingStrategy}>
              {ids.map((pid) => {
                const p = pages.find((candidate) => candidate.id === pid);
                return p ? <PageRow key={p.id} editor={editor} id={p.id} title={p.title} current={p.id === currentPage} /> : null;
              })}
            </SortableContext>
          </DndContext>
          {READ_ONLY || locked ? null : adding ? (
            <input
              className="rail-input"
              autoFocus
              placeholder="Page title"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              onBlur={add}
              onKeyDown={(e) => {
                if (e.key === "Enter") add();
                if (e.key === "Escape") {
                  setTitle("");
                  setAdding(false);
                }
              }}
            />
          ) : (
            <button className="rail-row quiet" onClick={() => setAdding(true)}>
              <Plus size={14} strokeWidth={1.75} />
              <span className="rail-row-title">New page</span>
            </button>
          )}
        </div>
        {page && Object.keys(page.variables).length ? (
          <div className="rail-section">
            <div className="rail-label">Variables</div>
            {Object.entries(page.variables).map(([name, variable]) => {
              const placed = page.cards.some((c) => c.control === name);
              return (
                <div key={name} className="rail-var">
                  <span className="rail-row-title">{name}</span>
                  <span className="rail-var-value">{String(held[page.id]?.[name] ?? variable.value)}</span>
                  {placed || READ_ONLY || locked ? null : (
                    <button className="icon-button small" aria-label={`Put the ${name} control on the canvas`} data-tip="Put its control on the canvas" onClick={() => void addControl(page.id, name, editor.getViewportPageBounds().center)}>
                      <SlidersHorizontal size={14} strokeWidth={1.75} />
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        ) : null}
      </aside>
      {open ? (
        <div
          className="rail-resizer"
          style={{ left: `calc(12px + ${width}px - 4px)` }}
          role="separator"
          aria-orientation="vertical"
          aria-label="Resize the pages panel"
          onPointerDown={resize}
          onPointerMove={(event) => {
            if (dragging.current) setWidth(Math.min(MAX_W, Math.max(MIN_W, event.clientX - 12)));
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
