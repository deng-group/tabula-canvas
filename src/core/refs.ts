/**
 * Links and citations: pure rules shared by the server and the browser (no imports, so the web app can use them).
 */

/**
 * What a link goes to: `https://...` (a web address, opened in a new tab), `<page>` or `<page>/<card>` on the same board,
 * or `<token>`, `<token>/<page>`, `<token>/<page>/<card>` on another board of the workspace (the token is the board's
 * address, 8 hex digits).
 */
export const LINK_TARGETS = "https://..., <page>, <page>/<card>, <board token>, <board token>/<page> or <board token>/<page>/<card>";

export type LinkTarget = { url: string } | { board: string | null; page: string | null; card: string | null };

/** Read a link against the board it sits on; null when its form is none of LINK_TARGETS. */
export function parseLink(link: string, pages: string[]): LinkTarget | null {
  if (/^https?:\/\//.test(link)) return { url: link };
  const parts = link.split("/");
  if (parts.length > 3 || parts.some((part) => !/^[a-z0-9][a-z0-9_-]{0,63}$/.test(part))) return null;
  if (pages.includes(parts[0]!) || !/^[0-9a-f]{8}$/.test(parts[0]!)) {
    if (parts.length > 2) return null;
    return { board: null, page: parts[0]!, card: parts[1] ?? null };
  }
  return { board: parts[0]!, page: parts[1] ?? null, card: parts[2] ?? null };
}

/** The address an embed shows: a YouTube watch, short or youtu.be link becomes its player; any other web address is kept; a file is served by the board. */
export function embedSource(embed: string): string | null {
  if (!/^https?:\/\//.test(embed)) return null;
  const url = new URL(embed);
  const host = url.hostname.replace(/^www\.|^m\./, "");
  let video: string | null = null;
  if (host === "youtu.be") video = url.pathname.slice(1);
  else if (host === "youtube.com" && url.pathname === "/watch") video = url.searchParams.get("v");
  else if (host === "youtube.com" && /^\/(shorts|live|embed)\//.test(url.pathname)) video = url.pathname.split("/")[2] ?? null;
  if (!video) return embed;
  const start = url.searchParams.get("t") ?? url.searchParams.get("start");
  return `https://www.youtube-nocookie.com/embed/${video}${start ? `?start=${parseInt(start, 10) || 0}` : ""}`;
}

/**
 * Every citation in a Markdown text, in order of first use, each once. The forms: `[@key]` and `[@a; @b, p. 5]`
 * (pandoc), a bare DOI or doi.org address, `arXiv:2401.12345` or an arxiv.org address, `pmid:123`, `PMC123`,
 * `isbn:978...`. A key is a DOI, `doi:...`, `arxiv:...`, `pmid:...`, `isbn:...`, `wikidata:Q...`, `pb:<paperbank id>`
 * or a BibTeX key in the board's references.bib.
 */
export const CITATION_GROUP = /\[(-?@[^\]\n]+)\]/g;
export const BARE_CITATION = /(?<![\w@/:[])(?:https?:\/\/(?:dx\.)?doi\.org\/|doi:\s*)?(10\.\d{4,9}\/[^\s\]\[;,<>"]*[^\s\]\[;,.<>")])|(?<![\w@[])(?:arXiv:|https?:\/\/arxiv\.org\/abs\/)(\d{4}\.\d{4,5})(?:v\d+)?|(?<![\w@[])(pmid:\d+|PMC\d+)/gi;

/** The keys of one `[@...]` group, with what follows each key (a page, a note). */
export function groupKeys(group: string): { key: string; note: string }[] {
  const keys: { key: string; note: string }[] = [];
  for (const part of group.split(";")) {
    const found = /^\s*-?@([^\s,]+?)[.,]?(?:,\s*(.*))?\s*$/.exec(part);
    if (found) keys.push({ key: found[1]!, note: found[2] ?? "" });
  }
  return keys;
}

/** A citation key in one canonical spelling, so the same paper cited two ways is resolved once. */
export function canonicalKey(key: string): string {
  const doi = /^(?:doi:|https?:\/\/(?:dx\.)?doi\.org\/)?(10\.\d{4,9}\/\S+)$/i.exec(key);
  if (doi) return `doi:${doi[1]!.toLowerCase()}`;
  const arxiv = /^(?:arxiv:|https?:\/\/arxiv\.org\/abs\/)(\d{4}\.\d{4,5})(?:v\d+)?$/i.exec(key);
  if (arxiv) return `arxiv:${arxiv[1]}`;
  if (/^pmid:\d+$/i.test(key)) return key.toLowerCase();
  if (/^pmc\d+$/i.test(key)) return key.toUpperCase();
  if (/^isbn:[\d-]+x?$/i.test(key)) return `isbn:${key.slice(5).replace(/-/g, "")}`;
  if (/^(wikidata:)?Q\d+$/.test(key)) return `wikidata:${key.replace(/^wikidata:/, "")}`;
  if (/^pb:[0-9a-f]{6,64}$/.test(key)) return key;
  return key;
}

export function citationsIn(markdown: string): string[] {
  const found: string[] = [];
  const add = (key: string) => {
    const canonical = canonicalKey(key);
    if (!found.includes(canonical)) found.push(canonical);
  };
  for (const group of markdown.matchAll(CITATION_GROUP)) for (const { key } of groupKeys(group[1]!)) add(key);
  const rest = markdown.replace(CITATION_GROUP, " ");
  for (const bare of rest.matchAll(BARE_CITATION)) add(bare[1] ? `doi:${bare[1]}` : bare[2] ? `arxiv:${bare[2]}` : bare[3]!);
  return found;
}

const VALUE_REF = /\{\{\s*([A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)?)\.([A-Za-z0-9_.-]+)\s*\}\}/g;

/** Put the values script cards printed (`"values": {...}`) into a text: `{{card.key}}` names a card of the same page and one of its values, `{{page/card.key}}` a card of another page; a reference that does not resolve is kept as written and listed. */
export function fillValues(text: string, valuesOf: (card: string) => Record<string, string | number> | undefined): { text: string; missing: string[] } {
  const missing: string[] = [];
  const filled = text.replace(VALUE_REF, (whole, card: string, key: string) => {
    const value = valuesOf(card)?.[key];
    if (value === undefined) {
      missing.push(`${card}.${key}`);
      return whole;
    }
    return String(value);
  });
  return { text: filled, missing };
}
