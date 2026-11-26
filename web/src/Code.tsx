/**
 * A code card's body: the text highlighted by highlight.js (BSD-3-Clause, https://highlightjs.org) in the language the
 * card names, under a caption line naming its file or language. Only the languages registered here are bundled; an
 * unknown one shows as plain text.
 */
import hljs from "highlight.js/lib/core";
import bash from "highlight.js/lib/languages/bash";
import c from "highlight.js/lib/languages/c";
import cpp from "highlight.js/lib/languages/cpp";
import css from "highlight.js/lib/languages/css";
import fortran from "highlight.js/lib/languages/fortran";
import go from "highlight.js/lib/languages/go";
import ini from "highlight.js/lib/languages/ini";
import javascript from "highlight.js/lib/languages/javascript";
import json from "highlight.js/lib/languages/json";
import julia from "highlight.js/lib/languages/julia";
import latex from "highlight.js/lib/languages/latex";
import markdown from "highlight.js/lib/languages/markdown";
import plaintext from "highlight.js/lib/languages/plaintext";
import python from "highlight.js/lib/languages/python";
import r from "highlight.js/lib/languages/r";
import rust from "highlight.js/lib/languages/rust";
import sql from "highlight.js/lib/languages/sql";
import typescript from "highlight.js/lib/languages/typescript";
import xml from "highlight.js/lib/languages/xml";
import yaml from "highlight.js/lib/languages/yaml";
import "highlight.js/styles/github.css";
import { useEffect, useMemo } from "react";
import { useValue } from "tldraw";
import { wrapsCode } from "./model";

const LANGUAGES = { bash, c, cpp, css, fortran, go, ini, javascript, json, julia, latex, markdown, plaintext, python, r, rust, sql, typescript, xml, yaml };
for (const [name, language] of Object.entries(LANGUAGES)) hljs.registerLanguage(name, language);

/** highlight.js's HTML cut into one piece per line, with the spans open at each line break closed and opened again, so a line can be laid out on its own. */
function splitLines(html: string): string[] {
  const lines: string[] = [];
  const open: string[] = [];
  let line = "";
  for (const token of html.split(/(<span[^>]*>|<\/span>|\n)/)) {
    if (token === "\n") {
      lines.push(line + "</span>".repeat(open.length));
      line = open.join("");
    } else {
      if (token.startsWith("<span")) open.push(token);
      else if (token === "</span>") open.pop();
      line += token;
    }
  }
  lines.push(line);
  return lines;
}

/** How many columns of indentation a line starts with (a tab counts as the browser's tab stop of 8). */
function indentOf(line: string): number {
  let columns = 0;
  for (const character of line) {
    if (character === " ") columns += 1;
    else if (character === "\t") columns += 8 - (columns % 8);
    else break;
  }
  return columns;
}

/** Whether a screen point lies on a line's text or on the horizontal scrollbar of the code area; the empty space around and after the lines belongs to the card. */
function onTextOrScrollbar(pre: HTMLPreElement, x: number, y: number): boolean {
  const box = pre.getBoundingClientRect();
  const scale = box.height / pre.offsetHeight || 1;
  if (y > box.top + (pre.clientTop + pre.clientHeight) * scale) return true;
  const code = pre.querySelector("code");
  if (!code) return false;
  const half = (parseFloat(getComputedStyle(code).lineHeight) * scale) / 2;
  const text = document.createRange();
  for (const line of code.querySelectorAll(".code-line")) {
    const lineBox = line.getBoundingClientRect();
    if (y < lineBox.top || y > lineBox.bottom) continue;
    text.selectNodeContents(line);
    for (const piece of text.getClientRects()) if (piece.width > 0 && x >= piece.left && x <= piece.right && Math.abs(y - (piece.top + piece.bottom) / 2) <= half) return true;
  }
  return false;
}

/** A press on the code's text takes the pointer for itself, so a drag selects text and a double-click a word, as in an editor; a press anywhere else on the card (its caption, the margins, the space after a line) selects, moves and resizes the card. `onPress` lets the board drop its own selection, so Cmd/Ctrl+C copies the text, not the card. A wrapped line goes on at its own indentation. */
export function CodeView({ code, language, caption, onRendered, onPress }: { code: string; language: string; caption: string; onRendered: () => void; onPress: () => void }) {
  const html = useMemo(() => {
    const highlighted = splitLines(hljs.highlight(code, { language: hljs.getLanguage(language) ? language : "plaintext", ignoreIllegals: true }).value);
    const plain = code.split("\n");
    let joined = "";
    for (let i = 0; i < highlighted.length; i++) joined += `<span class="code-line" style="--indent: ${indentOf(plain[i] ?? "")}ch">${plain[i] ? highlighted[i] : "<br>"}</span>`;
    return joined;
  }, [code, language]);
  const wrap = useValue(wrapsCode);
  useEffect(() => {
    const frame = requestAnimationFrame(onRendered);
    return () => cancelAnimationFrame(frame);
  }, [html, wrap]);
  return (
    <figure className={wrap ? "code-block wrap" : "code-block"}>
      <figcaption className="code-caption">{caption}</figcaption>
      <pre
        onPointerDown={(event) => {
          if (event.button !== 0 || !onTextOrScrollbar(event.currentTarget, event.clientX, event.clientY)) return;
          event.stopPropagation();
          onPress();
        }}
      >
        <code className="hljs" dangerouslySetInnerHTML={{ __html: html }} />
      </pre>
    </figure>
  );
}
