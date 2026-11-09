/**
 * The page tabs and the current page's variables. A slider's new value reaches the frames of bound cards at once,
 * in this browser, and the server a moment later, which reruns the cards that depend on it.
 */
import { Plus } from "lucide-react";
import { useRef } from "react";
import { useValue, type Editor } from "tldraw";
import { addPage, board, renamePage, saveVariable, setValue, values, type Variable } from "./model";

const pageIdOf = (page: string) => `page:${page}`;
const SEND_EVERY_MS = 120;

export function PageTabs({ editor }: { editor: Editor }) {
  const loaded = useValue(board);
  const current = useValue("current page", () => editor.getCurrentPageId(), [editor]);
  if (!loaded) return null;
  const add = () => {
    const title = prompt("Title of the new page");
    if (!title) return;
    let id = title.toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "") || "page";
    while (loaded.pages.some((p) => p.id === id)) id = `${id}-2`;
    void addPage(id, title);
  };
  const rename = (id: string, title: string) => {
    const next = prompt("Page title", title);
    if (next && next !== title) void renamePage(id, next);
  };
  return (
    <nav className="tabs pane" aria-label="Pages">
      <span className="board-title">{loaded.title}</span>
      <span className="rule vertical" />
      {loaded.pages.map((page) => (
        <button
          key={page.id}
          className="pill"
          aria-current={pageIdOf(page.id) === current ? "page" : undefined}
          onClick={() => editor.setCurrentPage(pageIdOf(page.id) as never)}
          onDoubleClick={() => rename(page.id, page.title)}
          data-tip="Double-click to rename"
        >
          {page.title}
        </button>
      ))}
      <button className="icon-button" onClick={add} aria-label="Add a page" data-tip="Add a page">
        <Plus size={15} strokeWidth={1.75} />
      </button>
    </nav>
  );
}

function Control({ page, name, variable }: { page: string; name: string; variable: Variable }) {
  const value = useValue("value", () => values.get()[page]?.[name] ?? variable.value, [page, name]);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const latest = useRef<number | string>(value);
  const change = (next: number | string) => {
    setValue(page, name, next);
    latest.current = next;
    if (timer.current) return;
    timer.current = setTimeout(() => {
      timer.current = null;
      void saveVariable(page, name, latest.current);
    }, SEND_EVERY_MS);
  };
  if (variable.type === "number")
    return (
      <label className="variable">
        <span className="variable-name">{name}</span>
        <input type="range" min={variable.min} max={variable.max} step={variable.step} value={Number(value)} onChange={(e) => change(Number(e.target.value))} />
        <output>{value}</output>
      </label>
    );
  return (
    <label className="variable">
      <span className="variable-name">{name}</span>
      <select value={String(value)} onChange={(e) => change(e.target.value)}>
        {variable.options.map((option) => (
          <option key={option}>{option}</option>
        ))}
      </select>
    </label>
  );
}

export function VariableBar({ editor }: { editor: Editor }) {
  const loaded = useValue(board);
  const current = useValue("current page", () => editor.getCurrentPageId().slice("page:".length), [editor]);
  const page = loaded?.pages.find((p) => p.id === current);
  if (!page || !Object.keys(page.variables).length) return null;
  return (
    <div className="variables pane">
      {Object.entries(page.variables).map(([name, variable]) => (
        <Control key={name} page={page.id} name={name} variable={variable} />
      ))}
    </div>
  );
}
