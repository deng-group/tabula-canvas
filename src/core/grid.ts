/**
 * The page grid: 12 columns of 96 with 24 gutters and 12 margins tile the 1440-unit page, and every y and every height
 * is a multiple of the 8-unit row. Columns repeat past the first screen at the same pitch (120), so column 12 starts
 * the next screen's first column. A card's width is a span of whole columns; the standard spans are 3, 4, 6, 8 and 12.
 * The rules here take boxes and return boxes: snapping, spans, the nearest free cell, the band `tabula space` moves,
 * and a board's migration onto the grid.
 *
 * After Material Design's 12-column desktop grid and 8 dp baseline (https://m2.material.io/design/layout/responsive-layout-grid.html),
 * Tableau's tiled and floating dashboard items (https://help.tableau.com/current/pro/desktop/en-us/dashboards_organize_floatingandtiled.htm)
 * and react-grid-layout's collision rules (https://github.com/react-grid-layout/react-grid-layout).
 */
import { z } from "zod";

export const gridSpec = z
  .object({
    columns: z.number().int().positive(),
    column: z.number().positive(),
    gutter: z.number().nonnegative(),
    margin: z.number().nonnegative(),
    row: z.number().positive(),
    spans: z.array(z.number().int().positive()).min(1).optional(),
  })
  .strict();
export type Grid = z.infer<typeof gridSpec>;

export const DEFAULT_GRID: Grid = { columns: 12, column: 96, gutter: 24, margin: 12, row: 8 };
export const STANDARD_SPANS = [3, 4, 6, 8, 12];

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface Item extends Box {
  id: string;
  section?: boolean;
}

export const pitch = (grid: Grid) => grid.column + grid.gutter;
/** The left edge of column `index` (0 is the first column of the first screen). */
export const columnX = (grid: Grid, index: number) => grid.margin + index * pitch(grid);
export const spanWidth = (grid: Grid, span: number) => span * grid.column + (span - 1) * grid.gutter;
export const columnAt = (grid: Grid, x: number) => Math.round((x - grid.margin) / pitch(grid));
export const spanOf = (grid: Grid, w: number) => Math.max(1, Math.round((w + grid.gutter) / pitch(grid)));
export const standardSpans = (grid: Grid) => grid.spans ?? STANDARD_SPANS;
export const toRow = (grid: Grid, value: number) => Math.round(value / grid.row) * grid.row;
export const upToRow = (grid: Grid, value: number) => Math.ceil(value / grid.row - 1e-9) * grid.row;

export const meet = (a: Box, b: Box) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
export const rowsMeet = (a: Box, b: Box) => a.y < b.y + b.h && b.y < a.y + a.h;
export const columnsMeet = (a: Box, b: Box) => a.x < b.x + b.w && b.x < a.x + a.w;
export const within = (inner: Box, outer: Box) => inner.x >= outer.x && inner.y >= outer.y && inner.x + inner.w <= outer.x + outer.w && inner.y + inner.h <= outer.y + outer.h;

/** The standard span whose width is nearest `w`. */
export function standardSpan(grid: Grid, w: number): number {
  let best = standardSpans(grid)[0]!;
  for (const span of standardSpans(grid)) if (Math.abs(spanWidth(grid, span) - w) < Math.abs(spanWidth(grid, best) - w)) best = span;
  return best;
}

export const isStandardWidth = (grid: Grid, w: number) => standardSpans(grid).some((span) => spanWidth(grid, span) === w);

/** A box on the grid: x on the nearest column line, y and h on the row, w the nearest standard span (`standard`) or the nearest whole span (`any`). */
export function snapBox(grid: Grid, box: Box, widths: "standard" | "any"): Box {
  const span = widths === "standard" ? standardSpan(grid, box.w) : spanOf(grid, box.w);
  return { x: columnX(grid, columnAt(grid, box.x)), y: toRow(grid, box.y), w: spanWidth(grid, span), h: Math.max(grid.row, toRow(grid, box.h)) };
}

export function onGrid(grid: Grid, box: Box): boolean {
  return box.x === columnX(grid, columnAt(grid, box.x)) && box.w === spanWidth(grid, spanOf(grid, box.w)) && box.y % grid.row === 0 && box.h % grid.row === 0;
}

/**
 * The grid cell of the box's size nearest the box that meets none of `taken` and keeps at least a gutter from each
 * (cards in neighbouring columns are a gutter apart by construction).
 */
export function freeCell(grid: Grid, box: Box, taken: Box[]): Box {
  let right = box.x + box.w;
  let bottom = box.y + box.h;
  for (const other of taken) {
    right = Math.max(right, other.x + other.w);
    bottom = Math.max(bottom, other.y + other.h);
  }
  const lastColumn = columnAt(grid, right) + spanOf(grid, box.w) + 1;
  const lastRow = Math.ceil((bottom + grid.gutter) / grid.row);
  const clear = grid.gutter - 1;
  let best: Box | null = null;
  let bestDistance = Infinity;
  for (let column = 0; column <= lastColumn; column++)
    for (let row = 0; row <= lastRow; row++) {
      const cell = { x: columnX(grid, column), y: row * grid.row, w: box.w, h: box.h };
      const distance = (cell.x - box.x) ** 2 + (cell.y - box.y) ** 2;
      if (distance >= bestDistance) continue;
      const padded = { x: cell.x - clear, y: cell.y - clear, w: cell.w + 2 * clear, h: cell.h + 2 * clear };
      let free = true;
      for (const other of taken)
        if (meet(padded, other)) {
          free = false;
          break;
        }
      if (free) {
        best = cell;
        bestDistance = distance;
      }
    }
  return best ?? { ...box, y: upToRow(grid, bottom + grid.gutter) };
}

export type SpaceAt = { box: Box; id: string } | { column: number } | { row: number };

/**
 * What `tabula space` moves, by id, and how far. Right of a card: every item whose left edge is at or right of the card's
 * right edge and whose rows meet the card's rows, by N columns. Below a card: every item whose top is at or below the
 * card's bottom and whose columns meet the card's columns, by N rows. A column line (1 is the first column's left
 * edge) moves every item whose left edge is at or right of it; a row line (row r is y = r × row) every item whose top
 * is at or below it.
 */
export function spaceBand(grid: Grid, items: Item[], at: SpaceAt, direction: "right" | "down", count: number): { ids: string[]; dx: number; dy: number } {
  const ids: string[] = [];
  const dx = direction === "right" ? count * pitch(grid) : 0;
  const dy = direction === "down" ? count * grid.row : 0;
  for (const item of items) {
    let moves = false;
    if ("box" in at) {
      if (item.id === at.id) continue;
      if (direction === "right") moves = item.x >= at.box.x + at.box.w - 0.5 && rowsMeet(item, at.box);
      else moves = item.y >= at.box.y + at.box.h - 0.5 && columnsMeet(item, at.box);
    } else if ("column" in at) moves = item.x >= columnX(grid, at.column - 1) - 0.5;
    else moves = item.y >= at.row * grid.row - 0.5;
    if (moves) ids.push(item.id);
  }
  return { ids, dx, dy };
}

/**
 * A board's cards moved onto the grid, widths to the nearest whole span. Every card is snapped at once; where two snapped
 * cards would meet that did not meet before, the later in reading order stays where it is and is reported, until no such
 * pair is left. A section and the cards inside it are not counted as meeting.
 */
export function migrateBoxes(grid: Grid, items: Item[]): { moved: Record<string, Box>; unplaced: string[] } {
  const order = [...items].sort((a, b) => a.y - b.y || a.x - b.x);
  const snapped = new Map<string, Box>();
  for (const item of items) snapped.set(item.id, snapBox(grid, item, "any"));
  const kept = new Set<string>();
  const final = (item: Item): Box => (kept.has(item.id) ? item : snapped.get(item.id)!);
  for (let changed = true; changed; ) {
    changed = false;
    for (let i = 0; i < order.length; i++)
      for (let j = 0; j < i; j++) {
        const earlier = order[j]!;
        const later = order[i]!;
        if (kept.has(later.id) || !!earlier.section !== !!later.section) continue;
        if (meet(final(later), final(earlier)) && !meet(later, earlier)) {
          kept.add(later.id);
          changed = true;
        }
      }
  }
  const moved: Record<string, Box> = {};
  for (const item of items) {
    const box = snapped.get(item.id)!;
    if (kept.has(item.id) || (box.x === item.x && box.y === item.y && box.w === item.w && box.h === item.h)) continue;
    moved[item.id] = box;
  }
  return { moved, unplaced: order.filter((item) => kept.has(item.id)).map((item) => item.id) };
}
