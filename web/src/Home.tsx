/**
 * The workspace's home page at `/`, after folio's: every board the server holds, browsed like a file manager. The top
 * level lists the projects, then the boards in no project; opening a project lists its boards, with Up and a
 * breadcrumb to go back (the open project is the address's `?project=`, so Back and a reload keep it). A search field
 * narrows the rows by title or token; the sort, by last edit or by name, is remembered per browser. A board row's Move
 * and Archive show on hover or focus; Archived lists the archived boards, each with Unarchive.
 */
import { Archive, ArchiveRestore, ArrowUp, ChevronRight, Folder, FolderInput, FolderPlus, LayoutDashboard, Pencil, Plus, Search } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";

interface BoardRow {
  token: string;
  title: string;
  project: string | null;
  archived: boolean;
  pages: number;
  editedAt: string;
}

interface Project {
  name: string;
  slug: string;
}

type Sort = "edited" | "name";

const SORT_KEY = "tabula.home.sort";

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(path, { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  const answer = (await res.json()) as T & { error?: string; fix?: string };
  if (!res.ok) throw new Error(`${answer.error}${answer.fix ? ` (${answer.fix})` : ""}`);
  return answer;
}

function stored(): Sort {
  try {
    return localStorage.getItem(SORT_KEY) === "name" ? "name" : "edited";
  } catch {
    return "edited";
  }
}

function age(at: string): string {
  const minutes = Math.round((Date.now() - Date.parse(at)) / 60000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  return new Date(at).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
}

function projectInAddress(): string | null {
  return new URLSearchParams(location.search).get("project");
}

function NameInput({ placeholder, label, onDone }: { placeholder: string; label: string; onDone: (value: string | null) => void }) {
  const [value, setValue] = useState("");
  return (
    <input
      className="home-input"
      autoFocus
      aria-label={label}
      placeholder={placeholder}
      value={value}
      onChange={(e) => setValue(e.target.value)}
      onBlur={() => onDone(value.trim() || null)}
      onKeyDown={(e) => {
        if (e.key === "Enter") onDone(value.trim() || null);
        if (e.key === "Escape") onDone(null);
      }}
    />
  );
}

/** The board's title edited in its row: Enter or leaving saves, Escape cancels; an empty title goes to the server, which refuses it. */
function TitleInput({ value, onDone }: { value: string; onDone: (value: string | null) => void }) {
  const [draft, setDraft] = useState(value);
  const finished = useRef(false);
  const finish = (save: boolean) => {
    if (finished.current) return;
    finished.current = true;
    onDone(save ? draft.trim() : null);
  };
  return (
    <input
      className="home-input"
      autoFocus
      aria-label="Board title"
      value={draft}
      onFocus={(e) => e.currentTarget.select()}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={() => finish(true)}
      onKeyDown={(e) => {
        if (e.key === "Enter") finish(true);
        if (e.key === "Escape") finish(false);
      }}
    />
  );
}

function MoveMenu({ board, projects, onMove }: { board: BoardRow; projects: Project[]; onMove: (project: string | null) => void }) {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open) return;
    const close = () => setOpen(false);
    window.addEventListener("click", close);
    return () => window.removeEventListener("click", close);
  }, [open]);
  const choices: { label: string; value: string | null }[] = [];
  if (board.project) choices.push({ label: "No project", value: null });
  for (const project of projects) if (project.slug !== board.project) choices.push({ label: project.name, value: project.slug });
  if (!choices.length) return null;
  return (
    <span className="move">
      <button
        className="icon-button small"
        aria-label="Move to a project"
        data-tip="Move"
        onClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
          setOpen(!open);
        }}
      >
        <FolderInput size={14} strokeWidth={1.75} />
      </button>
      {open ? (
        <div className="menu pane" role="menu">
          {choices.map((choice) => (
            <button
              key={choice.label}
              role="menuitem"
              className="menu-item"
              onClick={(e) => {
                e.preventDefault();
                e.stopPropagation();
                setOpen(false);
                onMove(choice.value);
              }}
            >
              {choice.value ? <Folder size={14} strokeWidth={1.75} /> : <ArrowUp size={14} strokeWidth={1.75} />}
              {choice.label}
            </button>
          ))}
        </div>
      ) : null}
    </span>
  );
}

export function Home() {
  const [workspace, setWorkspace] = useState<{ name: string; single: boolean } | null>(null);
  const [boards, setBoards] = useState<BoardRow[] | null>(null);
  const [projects, setProjects] = useState<Project[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [project, setProject] = useState<string | null>(projectInAddress);
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<Sort>(stored);
  const [archived, setArchived] = useState(false);
  const [making, setMaking] = useState<"board" | "project" | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);

  const load = () => {
    void call<{ name: string; single: boolean }>("GET", "/api/workspace").then(setWorkspace, (e: Error) => setError(e.message));
    void call<BoardRow[]>("GET", "/api/boards").then(setBoards, (e: Error) => setError(e.message));
    void call<Project[]>("GET", "/api/projects").then(setProjects, (e: Error) => setError(e.message));
  };
  useEffect(() => {
    load();
    void fetch("/api/loaded", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ port: Number(location.port) }) });
    const events = new EventSource("/api/events");
    events.onmessage = () => load();
    const back = () => setProject(projectInAddress());
    addEventListener("popstate", back);
    return () => {
      events.close();
      removeEventListener("popstate", back);
    };
  }, []);
  const go = (next: string | null) => {
    const url = new URL(location.href);
    if (next === null) url.searchParams.delete("project");
    else url.searchParams.set("project", next);
    history.pushState(null, "", url);
    setProject(next);
    setQuery("");
  };
  const act = (work: Promise<unknown>) => {
    setError(null);
    work.then(load, (e: Error) => setError(e.message));
  };
  const rename = (token: string, value: string | null, was: string) => {
    setRenaming(null);
    if (value !== null && value !== was) act(call("PATCH", `/api/boards/${token}`, { title: value }));
  };
  const make = (kind: "board" | "project", value: string | null) => {
    setMaking(null);
    if (!value) return;
    if (kind === "project") act(call("POST", "/api/projects", { name: value }));
    else act(call<BoardRow>("POST", "/api/boards", { title: value, project }).then((row) => location.assign(`/${row.token}/`)));
  };

  const q = query.trim().toLowerCase();
  const pool = useMemo(() => (boards ?? []).filter((b) => b.archived === archived), [boards, archived]);
  const shown = useMemo(() => {
    const rows = pool.filter((b) => b.title.toLowerCase().includes(q) || b.token.includes(q));
    return rows.sort(sort === "name" ? (a, b) => a.title.localeCompare(b.title, undefined, { numeric: true, sensitivity: "base" }) : (a, b) => b.editedAt.localeCompare(a.editedAt));
  }, [pool, q, sort]);
  const archivedCount = (boards ?? []).filter((b) => b.archived).length;
  const current = projects.find((p) => p.slug === project) ?? null;
  const projectRows = project === null && !archived ? projects.filter((p) => !q || p.name.toLowerCase().includes(q)) : [];
  const boardRows = project === null ? (q ? shown : shown.filter((b) => !b.project)) : shown.filter((b) => b.project === project);
  const empty = !projectRows.length && !boardRows.length;

  return (
    <div className="home">
      <div className="home-inner">
        <header className="home-head">
          <h1>{workspace?.name ?? "tabula"}</h1>
          {workspace && !workspace.single ? (
            <span className="home-actions">
              <button className="pill outline" onClick={() => setMaking("board")}>
                <Plus size={14} strokeWidth={1.75} />
                New board
              </button>
              {project === null ? (
                <button className="pill outline" onClick={() => setMaking("project")}>
                  <FolderPlus size={14} strokeWidth={1.75} />
                  New project
                </button>
              ) : null}
            </span>
          ) : null}
        </header>
        {error ? (
          <p role="alert" className="home-error">
            {error}
          </p>
        ) : null}
        <nav className="address" aria-label="Location">
          <button className="icon-button small" aria-label="Up" disabled={project === null} onClick={() => go(null)}>
            <ArrowUp size={14} strokeWidth={1.75} />
          </button>
          <button className={project === null ? "crumb here" : "crumb"} onClick={() => go(null)}>
            All boards
          </button>
          {current ? (
            <>
              <ChevronRight size={14} strokeWidth={1.75} className="crumb-sep" />
              <span className="crumb here">{current.name}</span>
            </>
          ) : null}
        </nav>
        <div className="home-tools">
          <label className="search">
            <Search size={14} strokeWidth={1.75} />
            <input type="search" aria-label="Search boards" placeholder="Search by title or token" value={query} onChange={(e) => setQuery(e.target.value)} />
          </label>
          <div className="segmented" role="group" aria-label="Sort boards">
            {(["edited", "name"] as const).map((key) => (
              <button
                key={key}
                aria-pressed={sort === key}
                onClick={() => {
                  setSort(key);
                  try {
                    localStorage.setItem(SORT_KEY, key);
                  } catch {
                    return;
                  }
                }}
              >
                {key === "edited" ? "Edited" : "Name"}
              </button>
            ))}
          </div>
          {archivedCount || archived ? (
            <button className="pill" aria-pressed={archived} onClick={() => setArchived(!archived)}>
              Archived ({archivedCount})
            </button>
          ) : null}
        </div>
        <div className="listing">
          <div className="listing-head">
            <span />
            <span>Name</span>
            <span>Pages</span>
            <span>Edited</span>
            <span />
          </div>
          {making ? (
            <div className="listing-row making">
              {making === "board" ? <LayoutDashboard size={16} strokeWidth={1.75} /> : <Folder size={16} strokeWidth={1.75} />}
              <NameInput placeholder={making === "board" ? "Board title" : "Project name"} label={making === "board" ? "New board title" : "New project name"} onDone={(value) => make(making, value)} />
            </div>
          ) : null}
          {boards === null && !error ? <p className="listing-note">Reading the workspace</p> : null}
          {boards !== null && empty && !making ? (
            <p className="listing-note">{q ? `No board matches ${query.trim()}.` : archived ? "No archived boards." : project ? "This project is empty. Make a board in it with New board." : "No boards yet. Make one with New board, or: tabula new --title <title>"}</p>
          ) : null}
          {projectRows.map((p) => {
            let count = 0;
            for (const b of pool) if (b.project === p.slug) count += 1;
            return (
              <button key={p.slug} className="listing-row" onClick={() => go(p.slug)}>
                <Folder size={16} strokeWidth={1.75} className="row-icon folder" />
                <span className="row-title">{p.name}</span>
                <span className="row-meta">{count === 1 ? "1 board" : `${count} boards`}</span>
                <span className="row-meta" />
              </button>
            );
          })}
          {boardRows.map((b) => {
            const editing = renaming === b.token;
            const Row = editing ? "div" : "a";
            return (
            <Row key={b.token} className="listing-row" {...(editing ? {} : { href: `/${b.token}/` })}>
              <LayoutDashboard size={16} strokeWidth={1.75} className="row-icon" />
              <span className="row-title">
                {editing ? <TitleInput value={b.title} onDone={(value) => rename(b.token, value, b.title)} /> : b.title}
                {q && b.project ? <span className="row-project">{projects.find((p) => p.slug === b.project)?.name ?? b.project}</span> : null}
              </span>
              <span className="row-meta">{b.pages}</span>
              <span className="row-meta">{age(b.editedAt)}</span>
              <span className="row-actions">
                <button
                  className="icon-button small"
                  aria-label="Rename the board"
                  data-tip="Rename"
                  onClick={(e) => {
                    e.preventDefault();
                    setRenaming(b.token);
                  }}
                >
                  <Pencil size={14} strokeWidth={1.75} />
                </button>
                {workspace && !workspace.single ? <MoveMenu board={b} projects={projects} onMove={(to) => act(call("POST", `/api/boards/${b.token}/move`, { project: to }))} /> : null}
                <button
                  className="icon-button small"
                  aria-label={b.archived ? "Unarchive" : "Archive"}
                  data-tip={b.archived ? "Unarchive" : "Archive"}
                  onClick={(e) => {
                    e.preventDefault();
                    act(call("POST", `/api/boards/${b.token}/${b.archived ? "unarchive" : "archive"}`, {}));
                  }}
                >
                  {b.archived ? <ArchiveRestore size={14} strokeWidth={1.75} /> : <Archive size={14} strokeWidth={1.75} />}
                </button>
                <span className="row-token">{b.token}</span>
              </span>
            </Row>
            );
          })}
        </div>
      </div>
    </div>
  );
}
