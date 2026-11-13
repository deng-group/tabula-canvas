/**
 * Text blocks in Markdown (marked, with footnotes and KaTeX math), specialised in citations. A citation in any form
 * — `[@doi:10...]`, `[@a; @b, p. 5]` (pandoc), a bare DOI or doi.org address, `arXiv:...`, `pmid:...`, `[@pb:<paperbank
 * id>]`, a BibTeX key from references.bib — shows as its author and year, opens its full reference on a click (with
 * the DOI, the library PDF and a button that puts the paper on the board), and the block ends with its reference list.
 * A link whose address is a link target (`page/card`, a board token) moves the board instead of the browser.
 */
import katex from "katex";
import "katex/dist/katex.min.css";
import { Marked, type TokenizerAndRendererExtension } from "marked";
import markedFootnote from "marked-footnote";
import markedKatex from "marked-katex-extension";
import { useEffect, useRef } from "react";
import { BARE_CITATION, canonicalKey, CITATION_GROUP, groupKeys, parseLink } from "../../src/core/refs";
import { BASE, board, citations, type Citation } from "./model";

const escape = (text: string) => text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

function citeSpan(raw: string, keys: { key: string; note: string }[]): string {
  const data = escape(JSON.stringify(keys.map((k) => ({ key: canonicalKey(k.key), note: k.note }))));
  return `<button type="button" class="cite" data-cites="${data}">${escape(raw)}</button>`;
}

const groupCitation: TokenizerAndRendererExtension = {
  name: "citeGroup",
  level: "inline",
  start: (src) => src.indexOf("[@") >= 0 ? src.indexOf("[@") : src.indexOf("[-@") >= 0 ? src.indexOf("[-@") : undefined,
  tokenizer(src) {
    const match = /^\[(-?@[^\]\n]+)\]/.exec(src);
    if (!match) return undefined;
    const keys = groupKeys(match[1]!);
    return keys.length ? { type: "citeGroup", raw: match[0], keys } : undefined;
  },
  renderer: (token) => citeSpan(token.raw, token.keys as { key: string; note: string }[]),
};

const BARE_START = new RegExp(BARE_CITATION.source, "i");

const bareCitation: TokenizerAndRendererExtension = {
  name: "citeBare",
  level: "inline",
  start(src) {
    const found = BARE_START.exec(src);
    return found ? found.index : undefined;
  },
  tokenizer(src) {
    const found = new RegExp(`^(?:${BARE_CITATION.source})`, "i").exec(src);
    if (!found) return undefined;
    const key = found[1] ? `doi:${found[1]}` : found[2] ? `arxiv:${found[2]}` : found[3]!;
    return { type: "citeBare", raw: found[0], keys: [{ key, note: "" }] };
  },
  renderer: (token) => citeSpan(token.raw, token.keys as { key: string; note: string }[]),
};

const marked = new Marked({ gfm: true, breaks: true }, markedFootnote(), markedKatex({ throwOnError: false, nonStandard: true }), {
  extensions: [groupCitation, bareCitation],
  renderer: {
    link({ href, title, tokens }) {
      const words = this.parser.parseInline(tokens);
      const internal = !/^[a-z]+:/i.test(href) && parseLink(href, board.get()?.pages.map((p) => p.id) ?? []);
      if (internal) return `<a href="#" data-target="${escape(href)}">${words}</a>`;
      return `<a href="${escape(href)}" target="_blank" rel="noopener"${title ? ` aria-label="${escape(title)}"` : ""}>${words}</a>`;
    },
  },
});

export const renderMarkdown = (text: string) => marked.parse(text, { async: false }) as string;

/** A title or label with its `$...$` math typeset and everything else as plain text. */
export function mathInline(text: string): string {
  const parts = text.split(/(\$[^$\n]+\$)/g);
  let html = "";
  for (const part of parts) html += /^\$[^$\n]+\$$/.test(part) ? katex.renderToString(part.slice(1, -1), { throwOnError: false }) : escape(part);
  return html;
}

export function MathText({ text, className }: { text: string; className?: string }) {
  return <span className={className} dangerouslySetInnerHTML={{ __html: mathInline(text) }} />;
}

interface Cited {
  key: string;
  note: string;
}

function inText(cited: Cited[], found: Record<string, Citation>): string {
  const parts: string[] = [];
  for (const { key, note } of cited) {
    const citation = found[key];
    const short = citation?.ok ? citation.short! : key;
    parts.push(note ? `${short}, ${note}` : short);
  }
  return `(${parts.join("; ")})`;
}

/**
 * The popover of one citation: its full reference and what can be done with it. `onPlace` puts the paper on the board
 * as a paper card beside the text block.
 */
function openPopover(anchor: HTMLElement, cited: Cited[], found: Record<string, Citation>, onPlace: ((key: string) => void) | null): void {
  document.querySelector(".cite-popover")?.remove();
  const pane = document.createElement("div");
  pane.className = "cite-popover pane";
  for (const { key } of cited) {
    const citation = found[key];
    const entry = document.createElement("div");
    entry.className = "cite-entry";
    if (!citation?.ok) {
      entry.innerHTML = `<div class="cite-missing">${escape(key)}: ${escape(citation?.error ?? "not resolved")}</div>`;
      pane.append(entry);
      continue;
    }
    entry.innerHTML = `<div class="cite-reference">${citation.reference ?? ""}</div>`;
    const actions = document.createElement("div");
    actions.className = "cite-actions";
    if (citation.pdf) actions.insertAdjacentHTML("beforeend", `<a class="cite-action" href="${BASE}${citation.pdf}" target="_blank" rel="noopener">Open PDF</a>`);
    if (citation.url) actions.insertAdjacentHTML("beforeend", `<a class="cite-action" href="${escape(citation.url)}" target="_blank" rel="noopener">${citation.doi ? "DOI" : "Source"}</a>`);
    if (onPlace) {
      const place = document.createElement("button");
      place.type = "button";
      place.className = "cite-action";
      place.textContent = "Put on board";
      place.onclick = () => {
        onPlace(key);
        pane.remove();
      };
      actions.append(place);
    }
    const copy = document.createElement("button");
    copy.type = "button";
    copy.className = "cite-action";
    copy.textContent = "Copy citation";
    copy.onclick = () => void navigator.clipboard?.writeText(`[@${key}]`);
    actions.append(copy);
    entry.append(actions);
    pane.append(entry);
  }
  const box = anchor.getBoundingClientRect();
  pane.style.left = `${Math.min(box.left, innerWidth - 440)}px`;
  pane.style.top = `${box.bottom + 6}px`;
  document.body.append(pane);
  const close = (event: Event) => {
    if (event instanceof KeyboardEvent && event.key !== "Escape") return;
    if (event instanceof PointerEvent && pane.contains(event.target as Node)) return;
    pane.remove();
    removeEventListener("pointerdown", close, true);
    removeEventListener("keydown", close, true);
  };
  setTimeout(() => {
    addEventListener("pointerdown", close, true);
    addEventListener("keydown", close, true);
  });
}

/**
 * Markdown with its citations resolved: the in-text forms filled in once the server answers, and the reference list at
 * the end. `onFollow` follows a board link; `onPlace` puts a cited paper on the board.
 */
export function MarkdownView({ text, onFollow, onPlace, onRendered }: { text: string; onFollow: (target: string) => void; onPlace: ((key: string) => void) | null; onRendered?: () => void }) {
  const root = useRef<HTMLDivElement>(null);
  const html = renderMarkdown(text);
  useEffect(() => {
    const element = root.current;
    if (!element) return;
    const buttons = [...element.querySelectorAll<HTMLButtonElement>("button.cite")];
    const order: string[] = [];
    for (const button of buttons) for (const { key } of JSON.parse(button.dataset.cites!) as Cited[]) if (!order.includes(key)) order.push(key);
    let live = true;
    if (order.length)
      void citations(order).then((found) => {
        if (!live) return;
        for (const button of buttons) {
          const cited = JSON.parse(button.dataset.cites!) as Cited[];
          button.textContent = inText(cited, found);
          button.classList.toggle("unresolved", cited.some((c) => !found[c.key]?.ok));
          button.onclick = (event) => {
            event.stopPropagation();
            openPopover(button, cited, found, onPlace);
          };
        }
        const list = document.createElement("ol");
        list.className = "references";
        for (const key of order) {
          const citation = found[key];
          const item = document.createElement("li");
          item.innerHTML = citation?.ok ? citation.reference ?? key : `${escape(key)} <span class="cite-missing">(${escape(citation?.error ?? "not resolved")})</span>`;
          list.append(item);
        }
        element.querySelector("ol.references")?.remove();
        element.append(list);
        onRendered?.();
      });
    for (const anchor of element.querySelectorAll<HTMLAnchorElement>("a[data-target]"))
      anchor.onclick = (event) => {
        event.preventDefault();
        event.stopPropagation();
        onFollow(anchor.dataset.target!);
      };
    onRendered?.();
    return () => {
      live = false;
    };
  }, [html]);
  return <div ref={root} className="markdown" dangerouslySetInnerHTML={{ __html: html }} />;
}
