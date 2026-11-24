/**
 * Thread layout, the one place that decides where a laid-out card goes, shared by the server (which stores the
 * positions) and the browser (which previews a drag). A page's threads are columns, left to right; a thread's items run
 * down it in stored order, an item being a group or a card in no group. An item's frame fits around its cards, which keep
 * their places relative to each other. A thread is as wide as its widest item; threads sit `THREAD_GAP` apart. Nothing is
 * ever read back from y: the order is the stored order.
 *
 * After Figma's auto layout (hug-content frames in a stacked flow, https://help.figma.com/hc/en-us/articles/360040451373)
 * and react-grid-layout (live push-aside while an item is dragged, https://github.com/react-grid-layout/react-grid-layout).
 */
import type { Group, Thread } from "./board.js";

export const THREAD_GAP = 48;
export const GROUP_GAP = 24;
export const HEADER_H = 32;
export const HEADER_SPACE = 44;
export const EMPTY_THREAD_W = 280;

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface ThreadLayout {
  cards: Record<string, { x: number; y: number }>;
  threads: { id: string; title: string; x: number; y: number; w: number; h: number }[];
  frames: Record<string, Box>;
}

/** The cards of an item that are on the page: the group's members, or the card itself. */
export function itemCards(groups: Record<string, Group>, item: string, boxes: Record<string, Box>): string[] {
  const found: string[] = [];
  for (const id of groups[item]?.cards ?? [item]) if (boxes[id]) found.push(id);
  return found;
}

export function layoutThreads(threads: Thread[], groups: Record<string, Group>, boxes: Record<string, Box>, origin: { x: number; y: number }): ThreadLayout {
  const layout: ThreadLayout = { cards: {}, threads: [], frames: {} };
  let x = origin.x;
  for (const thread of threads) {
    const placed: { item: string; members: string[]; frame: Box }[] = [];
    let width = 0;
    for (const item of thread.groups) {
      const members = itemCards(groups, item, boxes);
      if (!members.length) continue;
      let left = Infinity;
      let top = Infinity;
      let right = -Infinity;
      let bottom = -Infinity;
      for (const id of members) {
        const box = boxes[id]!;
        left = Math.min(left, box.x);
        top = Math.min(top, box.y);
        right = Math.max(right, box.x + box.w);
        bottom = Math.max(bottom, box.y + box.h);
      }
      placed.push({ item, members, frame: { x: left, y: top, w: right - left, h: bottom - top } });
      width = Math.max(width, right - left);
    }
    let y = origin.y;
    for (const { item, members, frame } of placed) {
      for (const id of members) layout.cards[id] = { x: boxes[id]!.x + x - frame.x, y: boxes[id]!.y + y - frame.y };
      layout.frames[item] = { x, y, w: frame.w, h: frame.h };
      y += frame.h + GROUP_GAP;
    }
    const w = placed.length ? width : EMPTY_THREAD_W;
    layout.threads.push({ id: thread.id, title: thread.title, x, y: origin.y - HEADER_SPACE, w, h: placed.length ? y - GROUP_GAP - origin.y + HEADER_SPACE : HEADER_H });
    x += w + THREAD_GAP;
  }
  return layout;
}

/** The threads with an item taken out of every thread and put in thread `threadIndex` at `index` (the end when absent). */
export function withItemAt(threads: Thread[], item: string, threadIndex: number, index?: number): Thread[] {
  const next: Thread[] = [];
  for (const thread of threads) next.push({ ...thread, groups: thread.groups.filter((g) => g !== item) });
  const target = next[Math.max(0, Math.min(next.length - 1, threadIndex))];
  if (!target) return next;
  target.groups.splice(index === undefined ? target.groups.length : Math.max(0, Math.min(target.groups.length, index)), 0, item);
  return next;
}

/** The threads with thread `id` moved to `index` among them. */
export function withThreadAt(threads: Thread[], id: string, index: number): Thread[] {
  const moving = threads.find((t) => t.id === id);
  if (!moving) return threads;
  const rest = threads.filter((t) => t.id !== id);
  rest.splice(Math.max(0, Math.min(rest.length, index)), 0, moving);
  return rest;
}

/** Where an item dropped at `point` goes: the thread whose column the point is over, and its place among that thread's items by their vertical middles. `layout` is the layout without the dragged item. */
export function slotAt(layout: ThreadLayout, threads: Thread[], point: { x: number; y: number }): { thread: number; index: number } {
  let thread = layout.threads.length - 1;
  for (let i = 0; i < layout.threads.length; i++) {
    const column = layout.threads[i]!;
    if (point.x < column.x + column.w + THREAD_GAP / 2) {
      thread = i;
      break;
    }
  }
  let index = 0;
  for (const item of threads[thread]?.groups ?? []) {
    const frame = layout.frames[item];
    if (frame && frame.y + frame.h / 2 < point.y) index += 1;
  }
  return { thread: Math.max(0, thread), index };
}

/** Where a thread header dropped at x goes among the other threads, by their horizontal middles. */
export function threadIndexAt(layout: ThreadLayout, x: number): number {
  let index = 0;
  for (const column of layout.threads) if (column.x + column.w / 2 < x) index += 1;
  return index;
}

/** The first thread index and place an item holds, or null. */
export function slotOf(threads: Thread[], item: string): { thread: number; index: number } | null {
  for (let t = 0; t < threads.length; t++) {
    const index = threads[t]!.groups.indexOf(item);
    if (index >= 0) return { thread: t, index };
  }
  return null;
}

/**
 * The threads kept honest: an item that names no group and no free card goes; a card in a group is never an item of its
 * own; a group or card that no thread lists is adopted at the foot of the last thread (cards in the order given).
 */
export function normaliseThreads(threads: Thread[], groups: Record<string, Group>, cards: string[], sections: Set<string>): Thread[] {
  const inGroup = new Set<string>();
  for (const group of Object.values(groups)) for (const id of group.cards) inGroup.add(id);
  const free = new Set<string>();
  for (const id of cards) if (!inGroup.has(id) && !sections.has(id)) free.add(id);
  const seen = new Set<string>();
  const next: Thread[] = [];
  for (const thread of threads) {
    const items: string[] = [];
    for (const item of thread.groups) {
      if (seen.has(item) || !(groups[item] || free.has(item))) continue;
      seen.add(item);
      items.push(item);
    }
    next.push({ ...thread, groups: items });
  }
  const last = next[next.length - 1];
  if (!last) return next;
  for (const name of Object.keys(groups)) if (!seen.has(name)) last.groups.push(name);
  for (const id of cards) if (free.has(id) && !seen.has(id)) last.groups.push(id);
  return next;
}

/** The threads after the page's groups changed: a dissolved group's place goes to its cards, and a new group takes the place of its first card. */
export function reflowThreads(threads: Thread[], before: Record<string, Group>, after: Record<string, Group>): Thread[] {
  const next: Thread[] = [];
  for (const thread of threads) {
    const items: string[] = [];
    for (const item of thread.groups) {
      if (before[item] && !after[item]) items.push(...before[item]!.cards);
      else items.push(item);
    }
    next.push({ ...thread, groups: items });
  }
  for (const [name, group] of Object.entries(after)) {
    if (next.some((t) => t.groups.includes(name))) continue;
    let placed = false;
    for (const thread of next) {
      const items: string[] = [];
      for (const item of thread.groups) {
        if (!group.cards.includes(item)) items.push(item);
        else if (!placed) {
          items.push(name);
          placed = true;
        }
      }
      thread.groups = items;
    }
  }
  return next;
}
