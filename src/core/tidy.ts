/**
 * The layout problems `tabula check` reports for one page, from the cards' boxes alone: overlaps (an agent's are
 * defects; the user's are listed and left alone), a card that crosses a section it does not belong to, edges that
 * nearly line up, uneven gaps between neighbours, boxes off the grid or of a non-standard span, and a page past the
 * screen (one line for the page, not one per card).
 */
import { columnsMeet, isStandardWidth, meet, onGrid, rowsMeet, snapBox, spanWidth, standardSpan, within, type Box, type Grid } from "./grid.js";

export interface LayoutCard extends Box {
  id: string;
  section?: boolean;
  placed?: "user";
  /** Placed by a container that owns its position (a thread or a stack): its item in the thread, or its stack. */
  owner?: string;
}

export interface LayoutProblem {
  kind: "overlap" | "user-overlap" | "off-screen" | "crosses-section" | "near-miss" | "gap" | "off-grid" | "span";
  card: string;
  message: string;
  fix: string;
}

/** Edges this close but not equal were meant to line up. */
export const NEAR_MISS = 7;
/** Neighbours closer than this were meant to sit one gutter apart. */
export const NEIGHBOUR = 96;

export function layoutProblems(cards: LayoutCard[], page: string, screen: { w: number; h: number }, gutter: number, grid: Grid | undefined): LayoutProblem[] {
  const problems: LayoutProblem[] = [];
  const plain = cards.filter((c) => !c.section);
  const sections = cards.filter((c) => c.section);
  for (let i = 0; i < plain.length; i++)
    for (let j = i + 1; j < plain.length; j++) {
      const a = plain[i]!;
      const b = plain[j]!;
      if (!meet(a, b) || (a.owner && b.owner && a.owner !== b.owner && a.owner.startsWith("item:") && b.owner.startsWith("item:"))) continue;
      if (a.placed === "user" || b.placed === "user")
        problems.push({ kind: "user-overlap", card: a.id, message: `${a.id} and ${b.id} overlap where the user put them`, fix: "none: the user placed them; leave them as they are" });
      else problems.push({ kind: "overlap", card: a.id, message: `${a.id} and ${b.id} overlap`, fix: `move one to a free cell (the refusal of tabula card set ${b.id} --x X --y Y --page ${page} names the nearest), or make room: tabula space --at ${a.id} --down N --page ${page}` });
    }
  let right = 0;
  let bottom = 0;
  const outside: string[] = [];
  for (const card of cards) {
    right = Math.max(right, card.x + card.w);
    bottom = Math.max(bottom, card.y + card.h);
    if (card.x + card.w > screen.w || card.y + card.h > screen.h) outside.push(card.id);
  }
  if (outside.length)
    problems.push({
      kind: "off-screen",
      card: "",
      message: `the page reaches ${right} x ${bottom}, past the ${screen.w} x ${screen.h} screen; ${outside.length} card${outside.length === 1 ? "" : "s"} reach past it: ${outside.slice(0, 8).join(", ")}${outside.length > 8 ? ", ..." : ""}`,
      fix: `split the page into pages that each fit one screen (tabula apply with one page per topic), or shrink the cards; the screen is "screen": {"w", "h"} in board.json`,
    });
  for (const card of plain)
    for (const section of sections)
      if (meet(card, section) && !within(card, section))
        problems.push({ kind: "crosses-section", card: card.id, message: `${card.id} lies partly inside section ${section.id}`, fix: `move it wholly inside or wholly outside: tabula card set ${card.id} --x X --y Y --page ${page}, or tabula space --at ${section.id} --right N --page ${page}` });
  const free = plain.filter((c) => !c.owner);
  for (let i = 0; i < free.length; i++)
    for (let j = i + 1; j < free.length; j++) {
      const a = free[i]!;
      const b = free[j]!;
      const near: string[] = [];
      const close = (one: number, two: number) => one !== two && Math.abs(one - two) <= NEAR_MISS;
      if (rowsMeet(a, b)) {
        if (close(a.y, b.y)) near.push(`tops ${a.y} and ${b.y}`);
        if (close(a.y + a.h, b.y + b.h)) near.push(`bottoms ${a.y + a.h} and ${b.y + b.h}`);
      }
      if (columnsMeet(a, b) || (!rowsMeet(a, b) && Math.abs(a.x - b.x) <= NEAR_MISS)) {
        if (close(a.x, b.x)) near.push(`left edges ${a.x} and ${b.x}`);
        if (close(a.x + a.w, b.x + b.w)) near.push(`right edges ${a.x + a.w} and ${b.x + b.w}`);
      }
      if (near.length) problems.push({ kind: "near-miss", card: a.id, message: `${a.id} and ${b.id} nearly line up: ${near.join(", ")}`, fix: `give both the same edge: tabula card set ${b.id} --x X --y Y --page ${page}` });
    }
  for (const a of free) {
    let rightOf: { card: LayoutCard; gap: number } | null = null;
    let under: { card: LayoutCard; gap: number } | null = null;
    for (const b of free) {
      if (b === a) continue;
      const across = b.x - (a.x + a.w);
      if (rowsMeet(a, b) && across >= 0 && (!rightOf || across < rightOf.gap)) rightOf = { card: b, gap: across };
      const down = b.y - (a.y + a.h);
      if (columnsMeet(a, b) && down >= 0 && (!under || down < under.gap)) under = { card: b, gap: down };
    }
    for (const [neighbour, axis] of [[rightOf, "across"], [under, "down"]] as const)
      if (neighbour && neighbour.gap !== gutter && neighbour.gap < NEIGHBOUR)
        problems.push({ kind: "gap", card: a.id, message: `${a.id} and ${neighbour.card.id} are ${neighbour.gap} apart ${axis}, not the ${gutter} gutter`, fix: `tabula card set ${neighbour.card.id} --${axis === "across" ? "x" : "y"} ${axis === "across" ? a.x + a.w + gutter : a.y + a.h + gutter} --page ${page}` });
  }
  if (grid)
    for (const card of cards) {
      if (card.owner) continue;
      if (card.placed !== "user" && !onGrid(grid, card)) {
        const snapped = snapBox(grid, card, "any");
        problems.push({ kind: "off-grid", card: card.id, message: `${card.id} at ${card.x},${card.y} ${card.w}x${card.h} is off the grid`, fix: `tabula card set ${card.id} --x ${snapped.x} --y ${snapped.y} --w ${snapped.w} --h ${snapped.h} --page ${page}` });
      }
      if (!isStandardWidth(grid, card.w))
        problems.push({ kind: "span", card: card.id, message: `${card.id} is ${card.w} wide, not a standard span`, fix: `tabula card set ${card.id} --w ${spanWidth(grid, standardSpan(grid, card.w))} --page ${page}` });
    }
  return problems;
}
