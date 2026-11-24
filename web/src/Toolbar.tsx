/**
 * The tools: Select (V) picks and drags cards, Hand (H) pans, Text (T) places a text block where you click,
 * Comment (C) draws a comment box, Delete (Delete or Backspace) moves the selected cards to the board's trash, and
 * Cmd/Ctrl+Z brings them back. Search (Cmd/Ctrl+K) finds a card on any board. On a page whose cards have steps, the
 * arrow keys and the step buttons walk through them in order. With cards selected, a bar offers to stack them in a
 * column, arrange them in columns, connect two of them, or copy a card's link.
 */
import { ArrowRight, ChevronLeft, ChevronRight, Columns3, Eye, Group, Hand, Link2, Maximize, MessageSquare, Minus, MousePointer2, Plus, Rows3, Search, Trash2, Type, Ungroup, type LucideIcon } from "lucide-react";
import { useEffect } from "react";
import { useEditor, useValue, type Editor } from "tldraw";
import { nudgeItem } from "./threads";
import { groupsOn, groupSelected, leaveGroup, selectedCards, selectedGroups, selectionIsOneGroup, ungroupSelected } from "./groups";
import { addArrow, addTextCard, arrangeCards, board, copyText, deleteCard, READ_ONLY, restoreCard, saveGroup, say, searching, stackCards, TOKEN, tool, type Tool } from "./model";
import { goTo } from "./navigate";
import { pushUndo, redo, undo } from "./undo";

const ALL_TOOLS: { tool: Tool; label: string; key: string; icon: LucideIcon }[] = [
  { tool: "select", label: "Select", key: "v", icon: MousePointer2 },
  { tool: "hand", label: "Hand", key: "h", icon: Hand },
  { tool: "text", label: "Text", key: "t", icon: Type },
  { tool: "comment", label: "Comment", key: "c", icon: MessageSquare },
];

/** On the read-only address only the tools that look: Select and Hand. */
const TOOLS = READ_ONLY ? ALL_TOOLS.slice(0, 2) : ALL_TOOLS;

const ZOOM_MS = 160;

const typing = () => {
  const active = document.activeElement;
  return !!active && (active.tagName === "INPUT" || active.tagName === "TEXTAREA" || active.tagName === "SELECT" || (active as HTMLElement).isContentEditable);
};

/** Fit every card on the page, but never past 100%: a few small cards should not fill the screen at 400%. */
export function fitCards(editor: Editor, animate = true): void {
  const bounds = editor.getCurrentPageBounds();
  if (!bounds) return;
  const viewport = editor.getViewportScreenBounds();
  const style = getComputedStyle(document.documentElement);
  const rail = parseFloat(style.getPropertyValue("--rail-w")) || 0;
  const panel = parseFloat(style.getPropertyValue("--panel-w")) || 0;
  const left = rail ? rail + 24 : 0;
  const width = viewport.w - left - (panel ? panel + 24 : 0);
  const zoom = Math.min(1, (width - 120) / bounds.w, (viewport.h - 160) / bounds.h);
  const centreX = left + width / 2;
  editor.setCamera({ x: centreX / zoom - bounds.midX, y: viewport.h / 2 / zoom - bounds.midY, z: zoom }, animate ? { animation: { duration: ZOOM_MS } } : { immediate: true });
}

export function choose(editor: Editor, next: Tool): void {
  tool.set(next);
  editor.setCurrentTool(next === "hand" ? "hand" : "select");
}

function removeSelected(editor: Editor): void {
  if (READ_ONLY) return;
  const cards = selectedCards(editor);
  if (!cards.length) return;
  const page = cards[0]!.props.page;
  const gone = new Set<string>();
  for (const card of cards) gone.add(card.props.card);
  const affected: [string, { cards: string[]; title?: string }][] = [];
  for (const [name, group] of Object.entries(groupsOn(page))) if (group.cards.some((id) => gone.has(id))) affected.push([name, group]);
  editor.selectNone();
  const removeAll = () => Promise.all(cards.map((card) => deleteCard(card.props.page, card.props.card)));
  let removal = removeAll();
  pushUndo({
    undo: () =>
      void removal
        .then((answers) => Promise.all(answers.map((answer) => restoreCard(answer.kept))))
        .then(async () => {
          for (const [name, group] of affected) await saveGroup(page, name, group.cards, group.title);
        }),
    redo: () => (removal = removal.then(() => removeAll())),
  });
}

const pageOf = (editor: Editor) => editor.getCurrentPageId().slice("page:".length);

/** The cards of the current page that have a step, in step order. */
function steps(editor: Editor): { id: string; step: number }[] {
  const page = board.get()?.pages.find((p) => p.id === pageOf(editor));
  const found: { id: string; step: number }[] = [];
  for (const card of page?.cards ?? []) if (card.step) found.push({ id: card.id, step: card.step });
  return found.sort((a, b) => a.step - b.step);
}

let stepAt = -1;

function walk(editor: Editor, by: number): void {
  const path = steps(editor);
  if (!path.length) return;
  stepAt = Math.max(0, Math.min(path.length - 1, stepAt + by));
  goTo(editor, pageOf(editor), path[stepAt]!.id);
}

export function Toolbar({ editor }: { editor: Editor }) {
  const current = useValue(tool);
  const selected = useValue("selected", () => selectedCards(editor).length, [editor]);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (typing() || editor.getEditingShapeId()) return;
      const command = event.metaKey || event.ctrlKey;
      if (command && event.key.toLowerCase() === "k") return (event.preventDefault(), searching.set(true));
      if (command && !READ_ONLY && ((event.key.toLowerCase() === "z" && event.shiftKey) || event.key.toLowerCase() === "y")) return (event.preventDefault(), event.stopPropagation(), void redo());
      if (command && !READ_ONLY && event.key.toLowerCase() === "z") return (event.preventDefault(), event.stopPropagation(), void undo());
      if (!command && !editor.getSelectedShapeIds().length && (event.key === "ArrowRight" || event.key === "ArrowLeft") && steps(editor).length)
        return (event.preventDefault(), walk(editor, event.key === "ArrowRight" ? 1 : -1));
      if (command && (event.key === "=" || event.key === "+")) return (event.preventDefault(), void editor.zoomIn(undefined, { animation: { duration: ZOOM_MS } }));
      if (command && event.key === "-") return (event.preventDefault(), void editor.zoomOut(undefined, { animation: { duration: ZOOM_MS } }));
      if (command && event.key === "0") return (event.preventDefault(), void editor.resetZoom(undefined, { animation: { duration: ZOOM_MS } }));
      if (event.shiftKey && (event.key === "!" || event.code === "Digit1")) return (event.preventDefault(), fitCards(editor));
      if (event.altKey && !command && !READ_ONLY && event.key.startsWith("Arrow") && nudgeItem(editor, event.key)) {
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      if (command && !READ_ONLY && event.key.toLowerCase() === "g") {
        event.preventDefault();
        event.stopPropagation();
        return event.shiftKey ? ungroupSelected(editor) : groupSelected(editor);
      }
      if (command || event.altKey) return;
      if (event.key === "Delete" || event.key === "Backspace") {
        event.preventDefault();
        removeSelected(editor);
        return;
      }
      if (event.key === "Escape") {
        if (leaveGroup(editor)) event.stopPropagation();
        return choose(editor, "select");
      }
      for (const entry of TOOLS) if (event.key.toLowerCase() === entry.key) choose(editor, entry.tool);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [editor]);
  return (
    <div className="toolbar pane" role="toolbar" aria-label="Tools">
      {TOOLS.map((entry) => (
        <button
          key={entry.tool}
          className="icon-button"
          aria-pressed={current === entry.tool}
          aria-label={entry.label}
          onClick={() => choose(editor, entry.tool)}
          data-tip={`${entry.label}  ${entry.key.toUpperCase()}`}
        >
          <entry.icon size={16} strokeWidth={1.75} />
        </button>
      ))}
      {READ_ONLY ? (
        <span className="read-only-mark">
          <Eye size={15} strokeWidth={1.75} />
          Read only
        </span>
      ) : (
        <button className="icon-button danger" disabled={!selected} aria-label="Delete" onClick={() => removeSelected(editor)} data-tip="Delete  ⌫">
          <Trash2 size={16} strokeWidth={1.75} />
        </button>
      )}
      <span className="rule vertical" />
      <button className="icon-button" aria-label="Search" data-tip="Search  ⌘K" onClick={() => searching.set(true)}>
        <Search size={16} strokeWidth={1.75} />
      </button>
      <Story editor={editor} />
      <span className="rule vertical" />
      <Zoom editor={editor} />
      {READ_ONLY ? null : <SelectionBar editor={editor} />}
    </div>
  );
}

/** Previous and next step, and where in the path the view is, on a page whose cards have steps. */
function Story({ editor }: { editor: Editor }) {
  const count = useValue("steps", () => (board.get(), editor.getCurrentPageId(), steps(editor).length), [editor]);
  if (!count) return null;
  return (
    <div className="story" role="group" aria-label="Steps">
      <button className="icon-button" aria-label="Previous step" data-tip="Previous  ←" onClick={() => walk(editor, -1)}>
        <ChevronLeft size={16} strokeWidth={1.75} />
      </button>
      <span className="story-count">{stepAt >= 0 ? `${stepAt + 1} / ${count}` : `${count} steps`}</span>
      <button className="icon-button" aria-label="Next step" data-tip="Next  →" onClick={() => walk(editor, 1)}>
        <ChevronRight size={16} strokeWidth={1.75} />
      </button>
    </div>
  );
}

/** What can be done with the selected cards. */
function SelectionBar({ editor }: { editor: Editor }) {
  const ids = useValue("selected ids", () => selectedCards(editor).map((c) => c.props.card).join(","), [editor]);
  const grouped = useValue("selected groups", () => (board.get(), selectedGroups(editor).length > 0), [editor]);
  const whole = useValue("selection is a group", () => (board.get(), selectionIsOneGroup(editor)), [editor]);
  if (!ids) return null;
  const cards = ids.split(",");
  const page = pageOf(editor);
  return (
    <div className="selection-bar pane" role="toolbar" aria-label="Selected cards">
      {cards.length > 1 && !whole ? (
        <button className="text-button" aria-label="Group" data-tip="Group  ⌘G" onClick={() => groupSelected(editor)}>
          <Group size={15} strokeWidth={1.75} />
          Group
        </button>
      ) : null}
      {grouped ? (
        <button className="text-button" aria-label="Ungroup" data-tip="Ungroup  ⇧⌘G" onClick={() => ungroupSelected(editor)}>
          <Ungroup size={15} strokeWidth={1.75} />
          Ungroup
        </button>
      ) : null}
      {cards.length > 1 ? (
        <button className="text-button" onClick={() => void stackCards(page, `stack-${Date.now().toString(36)}`, cards)}>
          <Rows3 size={15} strokeWidth={1.75} />
          Stack
        </button>
      ) : null}
      {cards.length > 2 ? (
        <button className="text-button" onClick={() => void arrangeCards(page, cards, Math.ceil(Math.sqrt(cards.length)))}>
          <Columns3 size={15} strokeWidth={1.75} />
          Arrange
        </button>
      ) : null}
      {cards.length === 2 ? (
        <button className="text-button" onClick={() => void addArrow(page, cards[0]!, cards[1]!)}>
          <ArrowRight size={15} strokeWidth={1.75} />
          Connect
        </button>
      ) : null}
      {cards.length === 1 ? (
        <button
          className="text-button"
          onClick={() => {
            void copyText(`${TOKEN}/${page}/${cards[0]}`);
            say(`Copied ${TOKEN}/${page}/${cards[0]}`);
          }}
        >
          <Link2 size={15} strokeWidth={1.75} />
          Copy link
        </button>
      ) : null}
    </div>
  );
}

/** Zoom out, the zoom level (press for 100%), zoom in, and fit every card on the page. Pinch and Cmd/Ctrl +/- do the same. */
function Zoom({ editor }: { editor: Editor }) {
  const zoom = useValue("zoom", () => editor.getZoomLevel(), [editor]);
  const move = { animation: { duration: ZOOM_MS } };
  return (
    <div className="zoom" role="group" aria-label="Zoom">
      <button className="icon-button" aria-label="Zoom out" data-tip="Zoom out  ⌘−" onClick={() => editor.zoomOut(undefined, move)}>
        <Minus size={16} strokeWidth={1.75} />
      </button>
      <button className="zoom-level" aria-label="Reset zoom to 100%" data-tip="Actual size  ⌘0" onClick={() => editor.resetZoom(undefined, move)}>
        {Math.round(zoom * 100)}%
      </button>
      <button className="icon-button" aria-label="Zoom in" data-tip="Zoom in  ⌘+" onClick={() => editor.zoomIn(undefined, move)}>
        <Plus size={16} strokeWidth={1.75} />
      </button>
      <button className="icon-button" aria-label="Fit all cards" data-tip="Fit  ⇧1" onClick={() => fitCards(editor)}>
        <Maximize size={15} strokeWidth={1.75} />
      </button>
    </div>
  );
}

/** While the Text tool is on, a click on the canvas places a new text block there and opens it for typing. */
export function TextPlacer() {
  const editor = useEditor();
  const active = useValue("placing text", () => tool.get() === "text", []);
  if (!active) return null;
  const place = async (event: React.PointerEvent) => {
    event.stopPropagation();
    const at = editor.screenToPage({ x: event.clientX, y: event.clientY });
    const page = editor.getCurrentPageId().slice("page:".length);
    const taken = new Set(board.get()?.pages.find((p) => p.id === page)?.cards.map((c) => c.id) ?? []);
    let n = 1;
    while (taken.has(`text-${n}`)) n += 1;
    const id = `text-${n}`;
    choose(editor, "select");
    await addTextCard(page, id, Math.round(at.x), Math.round(at.y), "");
    const shapeId = `shape:${page}__${id}` as never;
    for (let i = 0; i < 50 && !editor.getShape(shapeId); i++) await new Promise((r) => setTimeout(r, 50));
    if (editor.getShape(shapeId)) {
      editor.select(shapeId);
      editor.setEditingShape(shapeId);
    }
  };
  return <div className="comment-capture text-capture" onPointerDown={(event) => void place(event)} />;
}
