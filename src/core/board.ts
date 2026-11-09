/**
 * The board's records and the pure rules about them. A board is a folder: `board.json`, one folder per page holding
 * `page.json`, and one folder per card holding `card.json` and the card's script (README, "The board on disk").
 */
import { z } from "zod";

export const ID = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const id = z.string().regex(ID, "an id is lowercase letters, digits, _ or -, starting with a letter or digit");

export const numberVariable = z
  .object({ type: z.literal("number"), min: z.number(), max: z.number(), step: z.number().positive().default(1), value: z.number() })
  .strict()
  .refine((v) => v.min <= v.max, { message: "min must not exceed max" })
  .refine((v) => v.value >= v.min && v.value <= v.max, { message: "value must lie between min and max" });

export const choiceVariable = z
  .object({ type: z.literal("choice"), options: z.array(z.string()).min(1), value: z.string() })
  .strict()
  .refine((v) => v.options.includes(v.value), { message: "value must be one of options" });

export const variable = z.union([numberVariable, choiceVariable]);
export type Variable = z.infer<typeof variable>;

export const TOKEN = /^[0-9a-f]{8}$/;

export const boardFile = z
  .object({
    title: z.string().min(1),
    pages: z.array(id),
    python: z.string().min(1).optional(),
    /** The board's address, `/<token>/`: 8 hex digits made once, kept when the board moves between projects. */
    token: z.string().regex(TOKEN).optional(),
    archived: z.boolean().optional(),
  })
  .strict();
export type BoardFile = z.infer<typeof boardFile>;

export const pageFile = z.object({ title: z.string().min(1), variables: z.record(id, variable).default({}) }).strict();
export type PageFile = z.infer<typeof pageFile>;

export const cardFile = z
  .object({
    title: z.string().default(""),
    x: z.number(),
    y: z.number(),
    w: z.number().positive(),
    h: z.number().positive(),
    script: z.string().min(1).default("card.py"),
    depends: z.array(id).default([]),
    bind: z.array(id).default([]),
    timeout: z.number().positive().default(300),
    text: z.string().optional(),
    control: id.optional(),
  })
  .strict()
  .refine((c) => c.text === undefined || c.control === undefined, { message: "a card is a text block or a control, not both" })
  .refine((c) => (c.text === undefined && c.control === undefined) || (c.depends.length === 0 && c.bind.length === 0), {
    message: "a text block or a control has no depends or bind",
  });
export type CardFile = z.infer<typeof cardFile>;

const varRef = z.object({ $var: id }).strict();
const position = z.union([z.number(), varRef]);
const axis = z
  .object({ label: z.string().optional(), min: z.number().optional(), max: z.number().optional(), data: z.array(z.union([z.number(), z.string()])).optional(), log: z.boolean().optional() })
  .strict();
const series = z
  .object({
    label: z.string().optional(),
    data: z.array(z.union([z.number(), z.null()])).optional(),
    points: z.array(z.object({ x: z.number(), y: z.number() }).strict()).optional(),
    color: z.string().optional(),
  })
  .strict();

/** A chart drawn in the browser (MUI X Charts). Reference lines may take their position from a page variable: `{"$var": "image"}`. */
export const chart = z
  .object({
    kind: z.enum(["line", "scatter", "bar"]),
    x: axis.optional(),
    y: axis.optional(),
    series: z.array(series).min(1),
    lines: z.array(z.object({ x: position.optional(), y: position.optional(), label: z.string().optional() }).strict()).default([]),
  })
  .strict()
  .refine((c) => c.kind === "scatter" ? c.series.every((s) => s.points) : c.series.every((s) => s.data) && c.x?.data !== undefined, {
    message: "a scatter series gives points [{x, y}]; a line or bar chart gives x.data and each series' data, aligned with it",
  });
export type Chart = z.infer<typeof chart>;

/** Every page variable a chart's reference lines name. */
export function chartVariables(value: Chart): string[] {
  const names: string[] = [];
  for (const line of value.lines) for (const at of [line.x, line.y]) if (at && typeof at === "object" && !names.includes(at.$var)) names.push(at.$var);
  return names;
}

/** What a card script prints as its last stdout line. */
export const cardOutput = z.union([
  z.object({ chart }).strict(),
  z.object({ image: z.string().min(1) }).strict(),
  z.object({ html: z.string().min(1) }).strict(),
  z.object({ table: z.object({ columns: z.array(z.string()), rows: z.array(z.array(z.union([z.string(), z.number(), z.null()]))) }).strict() }).strict(),
]);
export type CardOutput = z.infer<typeof cardOutput>;

/** A text card holds its words in card.json and has no script. */
export const isText = (card: Pick<CardFile, "text">) => card.text !== undefined;

/** A control card is the slider or select of one page variable, placed on the canvas like any card; it has no script. */
export const isControl = (card: Pick<CardFile, "control">) => card.control !== undefined;

/** Whether a card runs a script. */
export const runs = (card: Pick<CardFile, "text" | "control">) => !isText(card) && !isControl(card);

export interface Card extends CardFile {
  id: string;
  page: string;
}

export interface Page extends PageFile {
  id: string;
}

/** A refusal that names what was wrong and the command or edit that fixes it. */
export class Refused extends Error {
  constructor(
    message: string,
    readonly fix: string,
  ) {
    super(message);
  }
}

/** Read one record, refusing by field name and the file it came from. */
export function parseRecord<T>(schema: z.ZodType<T>, value: unknown, where: string, fix: string): T {
  const parsed = schema.safeParse(value);
  if (parsed.success) return parsed.data;
  const issues: string[] = [];
  for (const issue of parsed.error.issues) issues.push(`${issue.path.join(".") || "(top)"}: ${issue.message}`);
  throw new Refused(`${where}: ${issues.join("; ")}`, fix);
}

/** Every name a card depends on or binds that its page does not declare. */
export function undeclared(card: Pick<CardFile, "depends" | "bind" | "control">, page: PageFile): string[] {
  const missing: string[] = [];
  const names = [...card.depends, ...card.bind];
  if (card.control !== undefined) names.push(card.control);
  for (const name of names) if (!(name in page.variables) && !missing.includes(name)) missing.push(name);
  return missing;
}

/** The values a card's script sees: only the variables it depends on, in name order, so the cache key is stable. */
export function dependedValues(card: Pick<CardFile, "depends">, page: PageFile): Record<string, number | string> {
  const values: Record<string, number | string> = {};
  for (const name of [...card.depends].sort()) {
    const known = page.variables[name];
    if (known) values[name] = known.value;
  }
  return values;
}

/** Check a new value for a variable and return the variable holding it. */
export function withValue(current: Variable, raw: string | number, name: string): Variable {
  if (current.type === "number") {
    const value = typeof raw === "number" ? raw : Number(raw);
    if (!Number.isFinite(value)) throw new Refused(`variable ${name} is a number; ${raw} is not`, `tabula var set ${name} <number>`);
    if (value < current.min || value > current.max)
      throw new Refused(`variable ${name} runs from ${current.min} to ${current.max}; ${value} is outside`, `tabula var set ${name} <value between ${current.min} and ${current.max}>`);
    return { ...current, value };
  }
  const value = String(raw);
  if (!current.options.includes(value)) throw new Refused(`variable ${name} is one of ${current.options.join(", ")}; not ${value}`, `tabula var set ${name} <one of ${current.options.join("|")}>`);
  return { ...current, value };
}

export type Region = [number, number, number, number];

/** The cards a region on a page overlaps, in page coordinates. */
export function coveredCards(region: Region, cards: Card[]): string[] {
  const [x, y, w, h] = region;
  const covered: string[] = [];
  for (const card of cards) {
    const apart = card.x >= x + w || card.x + card.w <= x || card.y >= y + h || card.y + card.h <= y;
    if (!apart) covered.push(card.id);
  }
  return covered;
}
