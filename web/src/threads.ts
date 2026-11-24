/**
 * Threads in the browser: a page's columns, each a topic, holding groups top to bottom. The server decides every
 * position (src/core/layout.ts); this file previews it while an item or a header is dragged and sends the drop.
 *
 * While a group (or a card in no group) is dragged it follows the pointer, and the other items slide, animated, to
 * where the layout would put them with the dragged one at the place the pointer is over; letting go saves that place.
 * A thread header dragged sideways reorders the threads the same way. Alt+Left/Right moves the selected item to the
 * previous or next thread, Alt+Up/Down moves it within its thread.
 */
import type { Editor, TLShapeId, TLShapePartial } from "tldraw";
import { itemCards, layoutThreads, slotAt, slotOf, threadIndexAt, withItemAt, withThreadAt, type Box, type ThreadLayout } from "../../src/core/layout";
import { CARD, type CardShape } from "./CardShape";
import { selectedCards } from "./groups";
import { board, groupOfCard, moveItem, moveThread, shapeIdOf, threadIdOf, type Page, type Thread } from "./model";
import { asServer } from "./remote";
import { THREAD, type ThreadShape } from "./ThreadShape";
import { pushUndo } from "./undo";

type Drag = { kind: "item"; page: string; item: string; cards: string[] } | { kind: "thread"; page: string; thread: string };

const pageOf = (editor: Editor) => editor.getCurrentPageId().slice("page:".length);
const pageData = (id: string): Page | undefined => board.get()?.pages.find((p) => p.id === id);

function boxesOf(page: Page): Record<string, Box> {
  const boxes: Record<string, Box> = {};
  for (const card of page.cards) if (!card.section) boxes[card.id] = { x: card.x, y: card.y, w: card.w, h: card.collapsed ? 28 : card.h };
  return boxes;
}

/** The item the selection is, whole, on a threaded page: a group with every member selected, or a lone card in no group. Null otherwise. */
export function selectedItem(editor: Editor): { page: string; item: string; cards: string[] } | null {
  const cards = selectedCards(editor);
  if (!cards.length || cards.length !== editor.getSelectedShapes().length) return null;
  const page = pageData(cards[0]!.props.page);
  if (!page?.threads?.length) return null;
  const items = new Set<string>();
  for (const card of cards) items.add(groupOfCard(page.id, card.props.card) ?? card.props.card);
  if (items.size !== 1) return null;
  const item = [...items][0]!;
  const members = itemCards(page.groups ?? {}, item, boxesOf(page));
  if (members.length !== cards.length) return null;
  return { page: page.id, item, cards: members };
}

/** Whether a card's whole item is selected on a threaded page, so moving it is the layout's business and not a position to save. */
export function wholeItemSelected(editor: Editor, shape: CardShape): boolean {
  const whole = selectedItem(editor);
  return !!whole && whole.page === shape.props.page && whole.cards.includes(shape.props.card);
}

function dragOf(editor: Editor): Drag | null {
  const shapes = editor.getSelectedShapes();
  if (shapes.length === 1 && shapes[0]!.type === THREAD) {
    const header = shapes[0] as ThreadShape;
    return { kind: "thread", page: header.props.page, thread: header.props.thread };
  }
  const whole = selectedItem(editor);
  return whole ? { kind: "item", ...whole } : null;
}

interface Preview {
  threads: Thread[];
  layout: ThreadLayout;
}

/** The layout with the dragged item or thread at the place the pointer is over. */
function previewOf(page: Page, drag: Drag, point: { x: number; y: number }): Preview {
  const threads = page.threads!;
  const groups = page.groups ?? {};
  const boxes = boxesOf(page);
  const origin = page.layout!.origin;
  if (drag.kind === "thread") {
    const rest = threads.filter((t) => t.id !== drag.thread);
    const index = threadIndexAt(layoutThreads(rest, groups, boxes, origin), point.x);
    const next = withThreadAt(threads, drag.thread, index);
    return { threads: next, layout: layoutThreads(next, groups, boxes, origin) };
  }
  const rest = threads.map((t) => ({ ...t, groups: t.groups.filter((g) => g !== drag.item) }));
  const slot = slotAt(layoutThreads(rest, groups, boxes, origin), rest, point);
  const next = withItemAt(rest, drag.item, slot.thread, slot.index);
  return { threads: next, layout: layoutThreads(next, groups, boxes, origin) };
}

function slideTargets(page: Page, preview: Preview, drag: Drag): Map<TLShapeId, { x: number; y: number }> {
  const targets = new Map<TLShapeId, { x: number; y: number }>();
  const dragged = new Set<string>(drag.kind === "item" ? drag.cards : []);
  for (const card of page.cards) {
    const at = preview.layout.cards[card.id];
    if (at && !dragged.has(card.id)) targets.set(shapeIdOf(page.id, card.id), at);
  }
  for (const header of preview.layout.threads) if (drag.kind !== "thread" || header.id !== drag.thread) targets.set(threadIdOf(page.id, header.id), { x: header.x, y: header.y });
  return targets;
}

function originalTargets(page: Page): Map<TLShapeId, { x: number; y: number }> {
  const targets = new Map<TLShapeId, { x: number; y: number }>();
  for (const card of page.cards) targets.set(shapeIdOf(page.id, card.id), { x: card.x, y: card.y });
  for (const header of page.layout?.threads ?? []) targets.set(threadIdOf(page.id, header.id), { x: header.x, y: header.y });
  return targets;
}

const slotId = (threads: Thread[], at: { thread: number; index: number }) => ({ thread: threads[at.thread]!.id, index: at.index });

function placeItem(page: string, item: string, to: { thread: string; index: number }) {
  void moveItem(page, item, to.thread, to.index);
}

/** The drag loop: previews while an item or header is dragged, sends the drop, and slides everything else, a frame at a time. */
export function startThreadDrag(editor: Editor, reload: () => void): () => void {
  let active: { drag: Drag; preview: Preview | null } | null = null;
  let dropped = false;
  let targets = new Map<TLShapeId, { x: number; y: number }>();
  const onEvent = (info: { name: string }) => {
    if (info.name === "pointer_down") dropped = false;
    if (info.name === "pointer_up") dropped = true;
  };
  editor.on("event", onEvent);
  const finish = () => {
    const done = active!;
    active = null;
    const page = pageData(done.drag.page);
    if (!page?.threads || !done.preview || !dropped) {
      if (page) targets = originalTargets(page);
      reload();
      return;
    }
    const before = page.threads;
    const preview = done.preview.threads;
    if (done.drag.kind === "item") {
      const item = done.drag.item;
      const was = slotOf(before, item)!;
      const now = slotOf(preview, item)!;
      const from = slotId(before, was);
      const to = slotId(preview, now);
      placeItem(page.id, item, to);
      pushUndo({ undo: () => placeItem(page.id, item, from), redo: () => placeItem(page.id, item, to) });
    } else {
      const id = done.drag.thread;
      const afterOf = (threads: Thread[]) => threads[threads.findIndex((t) => t.id === id) - 1]?.id ?? null;
      const was = afterOf(before);
      const now = afterOf(preview);
      void moveThread(page.id, id, now);
      pushUndo({ undo: () => void moveThread(page.id, id, was), redo: () => void moveThread(page.id, id, now) });
    }
  };
  let frame = 0;
  const tick = () => {
    frame = requestAnimationFrame(tick);
    if (editor.isIn("select.translating")) {
      if (!active) {
        const drag = dragOf(editor);
        if (drag) active = { drag, preview: null };
      }
      const page = active ? pageData(active.drag.page) : undefined;
      if (active && page?.threads?.length && page.layout) {
        active.preview = previewOf(page, active.drag, editor.inputs.getCurrentPagePoint());
        targets = slideTargets(page, active.preview, active.drag);
      }
    } else if (active) finish();
    if (!targets.size) return;
    const moves: TLShapePartial[] = [];
    for (const [id, target] of targets) {
      const shape = editor.getShape(id);
      if (!shape) continue;
      const dx = target.x - shape.x;
      const dy = target.y - shape.y;
      if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) {
        if (dx || dy) moves.push({ id, type: shape.type, x: target.x, y: target.y });
        if (!active) targets.delete(id);
        continue;
      }
      moves.push({ id, type: shape.type, x: shape.x + dx * 0.3, y: shape.y + dy * 0.3 });
    }
    if (moves.length) asServer(editor, () => editor.updateShapes(moves));
  };
  frame = requestAnimationFrame(tick);
  return () => {
    cancelAnimationFrame(frame);
    editor.off("event", onEvent);
  };
}

/** Alt+arrow: Left and Right move the selected item to the previous or next thread (at the same place, or last), Up and Down one place within its thread. */
export function nudgeItem(editor: Editor, key: string): boolean {
  const whole = selectedItem(editor);
  const page = whole ? pageData(whole.page) : undefined;
  if (!whole || !page?.threads) return false;
  const here = slotOf(page.threads, whole.item);
  if (!here) return false;
  const step = key === "ArrowLeft" ? { thread: -1, index: 0 } : key === "ArrowRight" ? { thread: 1, index: 0 } : key === "ArrowUp" ? { thread: 0, index: -1 } : { thread: 0, index: 1 };
  const thread = here.thread + step.thread;
  if (thread < 0 || thread >= page.threads.length) return true;
  const length = page.threads[thread]!.groups.length - (step.thread ? 0 : 1);
  const index = step.thread ? Math.min(here.index, length) : here.index + step.index;
  if (!step.thread && (index < 0 || index > length)) return true;
  const from = slotId(page.threads, here);
  const to = slotId(page.threads, { thread, index });
  placeItem(page.id, whole.item, to);
  pushUndo({ undo: () => placeItem(page.id, whole.item, from), redo: () => placeItem(page.id, whole.item, to) });
  return true;
}
