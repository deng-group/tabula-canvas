/**
 * Search (Cmd/Ctrl+K): the cards of every board of the workspace whose title or words match, best first, each with the
 * board, the page and a piece of its text. Enter or a click goes there; Escape closes. On the read-only address only
 * this board is searched.
 */
import { useEffect, useRef, useState } from "react";
import { useValue, type Editor } from "tldraw";
import { searchCards, searching, TOKEN, type SearchHit } from "./model";
import { goTo } from "./navigate";

export function SearchDialog({ editor }: { editor: Editor }) {
  const open = useValue(searching);
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<SearchHit[]>([]);
  const [at, setAt] = useState(0);
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (open) requestAnimationFrame(() => field.current?.select());
  }, [open]);
  useEffect(() => {
    if (!query.trim()) return setHits([]);
    let live = true;
    const timer = setTimeout(() => void searchCards(query).then((found) => live && (setHits(found), setAt(0))).catch(() => undefined), 120);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [query]);
  if (!open) return null;
  const go = (hit: SearchHit) => {
    searching.set(false);
    if (hit.board === TOKEN) goTo(editor, hit.page, hit.card);
    else location.assign(`/${hit.board}/?${new URLSearchParams({ page: hit.page, card: hit.card })}`);
  };
  return (
    <div className="search-backdrop" onPointerDown={(e) => e.target === e.currentTarget && searching.set(false)}>
      <div className="search pane" role="dialog" aria-label="Search">
        <input
          ref={field}
          className="search-field"
          placeholder="Search cards on every board"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === "Escape") searching.set(false);
            if (e.key === "ArrowDown") (e.preventDefault(), setAt(Math.min(hits.length - 1, at + 1)));
            if (e.key === "ArrowUp") (e.preventDefault(), setAt(Math.max(0, at - 1)));
            if (e.key === "Enter" && hits[at]) go(hits[at]!);
          }}
        />
        <div className="search-hits" role="listbox">
          {hits.map((hit, i) => (
            <button key={hit.id} role="option" aria-selected={i === at} className="search-hit" onMouseEnter={() => setAt(i)} onClick={() => go(hit)}>
              <span className="search-hit-title">{hit.title}</span>
              <span className="search-hit-where">
                {hit.boardTitle} · {hit.pageTitle}
              </span>
              {hit.snippet ? <span className="search-hit-text">{hit.snippet}</span> : null}
            </button>
          ))}
          {query.trim() && !hits.length ? <p className="listing-note">Nothing matches</p> : null}
        </div>
      </div>
    </div>
  );
}
