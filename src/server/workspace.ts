/**
 * One server for a workspace of boards, after folio's: the home page at `/` lists every board by project, and each
 * board lives at `/<token>/`. A workspace is a folder holding `tabula.json` and `boards/`; a board is a folder under
 * `boards/` holding `board.json`, either directly or inside a project folder (`boards/<project>/<board>/`), and a
 * project folder holds `project.json` with the name as typed. Moving a board between projects renames its folder and
 * nothing else, so its token, comments and cache move with it. A board folder outside any workspace is served alone.
 *
 * Read-only address, after cavitas's: every board is also served at `/<secret>/<token>/`, one secret per server
 * start, where only GET is answered, so the address shows the board and changes nothing. `tabula link` also serves
 * that address on the interface the user's ssh came in on; that listener answers the secret paths and the web app's
 * own static files, nothing else, so knowing the host and the port is not knowing the address.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { randomBytes } from "node:crypto";
import { connect, createServer as createTcpServer } from "node:net";
import { basename, dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { Refused, TOKEN } from "../core/board.js";
import { BoardApp, searchIn, type SearchEntry } from "./boardapp.js";
import { Citations } from "./citations.js";
import { Events, forbidden, notFound, Routes, sendFile, text } from "./http.js";
import { BoardStore, writeAtomic } from "./store.js";

const WEB_DIST = fileURLToPath(new URL("../../web/dist", import.meta.url));

export const WORKSPACE_FILE = "tabula.json";
const PROJECT_FILE = "project.json";

/** A title as a folder name: lower case, every run of other characters one hyphen, at most 60 characters. */
export function slug(title: string): string {
  return title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60).replace(/-+$/, "");
}

/** The workspace a folder belongs to: the nearest folder upwards holding tabula.json, or null. */
export function workspaceOf(dir: string): string | null {
  let at = dir;
  while (true) {
    if (existsSync(join(at, WORKSPACE_FILE))) return at;
    const up = dirname(at);
    if (up === at) return null;
    at = up;
  }
}

export function initWorkspace(root: string, name: string): void {
  if (existsSync(join(root, WORKSPACE_FILE))) throw new Refused(`${root} is already a workspace`, `tabula home ${root}`);
  mkdirSync(join(root, "boards"), { recursive: true });
  writeAtomic(join(root, WORKSPACE_FILE), `${JSON.stringify({ name }, null, 2)}\n`);
}

interface Mounted {
  app: BoardApp;
  dir: string;
  project: string | null;
}

function newest(dir: string, depth = 0): number {
  let latest = 0;
  for (const name of readdirSync(dir)) {
    if (name === ".tabula" || name === "node_modules") continue;
    const path = join(dir, name);
    const info = statSync(path);
    latest = Math.max(latest, info.mtimeMs);
    if (info.isDirectory() && depth < 4) latest = Math.max(latest, newest(path, depth + 1));
  }
  return latest;
}

export class WorkspaceServer {
  readonly single: boolean;
  private boards = new Map<string, Mounted>();
  private events = new Events();
  private routes = new Routes();
  private http: Server | null = null;
  private direct: { server: Server; host: string; port: number } | null = null;
  private loads = new Map<number, number>();
  readonly secret = randomBytes(16).toString("base64url");
  port = 0;

  constructor(readonly root: string) {
    this.single = !existsSync(join(root, WORKSPACE_FILE));
    if (this.single && !existsSync(join(root, "board.json")))
      throw new Refused(`${root} is neither a workspace (tabula.json) nor a board (board.json)`, `tabula init ${root}, or tabula new ${root} --title "<title>"`);
    this.citations = new Citations(root, this.config());
    this.scan();
    this.defineRoutes();
  }

  readonly citations: Citations;

  /** The workspace's tabula.json (a lone board: its board.json), for settings such as `paperbank`. */
  private config(): Record<string, any> {
    const file = join(this.root, this.single ? "board.json" : WORKSPACE_FILE);
    try {
      return JSON.parse(readFileSync(file, "utf8")) as Record<string, any>;
    } catch {
      return {};
    }
  }

  /** Cards of every board matching the words, best first. */
  search(query: string) {
    const entries: SearchEntry[] = [];
    for (const { app } of this.boards.values()) if (!app.store.board.archived) entries.push(...app.searchEntries());
    return searchIn(entries, query);
  }

  private origin = () => `http://127.0.0.1:${this.port}`;

  get boardsDir(): string {
    return join(this.root, "boards");
  }

  get name(): string {
    if (this.single) return basename(this.root);
    try {
      return (JSON.parse(readFileSync(join(this.root, WORKSPACE_FILE), "utf8")) as { name?: string }).name || basename(this.root);
    } catch {
      return basename(this.root);
    }
  }

  /** Every board folder and its project, read from disk. */
  private found(): { dir: string; project: string | null }[] {
    if (this.single) return [{ dir: this.root, project: null }];
    const found: { dir: string; project: string | null }[] = [];
    if (!existsSync(this.boardsDir)) return found;
    for (const name of readdirSync(this.boardsDir).sort()) {
      const dir = join(this.boardsDir, name);
      if (!statSync(dir).isDirectory() || name.startsWith(".")) continue;
      if (existsSync(join(dir, "board.json"))) {
        found.push({ dir, project: null });
        continue;
      }
      for (const inner of readdirSync(dir).sort()) {
        const board = join(dir, inner);
        if (statSync(board).isDirectory() && existsSync(join(board, "board.json"))) found.push({ dir: board, project: name });
      }
    }
    return found;
  }

  /** Mount what is on disk and unmount what is gone; a board already mounted at the same folder is kept as it is. */
  scan(): void {
    const seen = new Set<string>();
    for (const { dir, project } of this.found()) {
      let token: string | null = null;
      for (const [known, mounted] of this.boards) if (mounted.dir === dir) token = known;
      if (token) {
        seen.add(token);
        continue;
      }
      const app = new BoardApp(dir, this.origin, { boards: () => [...this.boards.keys()], citations: this.citations, bibFiles: [join(this.root, "references.bib")] });
      const clash = this.boards.get(app.token);
      if (clash) throw new Refused(`${dir} and ${clash.dir} carry the same token ${app.token}`, `delete "token" from one of their board.json files`);
      this.boards.set(app.token, { app, dir, project });
      seen.add(app.token);
    }
    for (const [token, mounted] of this.boards) {
      if (seen.has(token)) continue;
      void mounted.app.close();
      this.boards.delete(token);
    }
  }

  board(token: string): Mounted {
    const mounted = this.boards.get(token);
    if (!mounted) throw new Refused(`no board with token ${token}`, "tabula boards  # every board and its token");
    return mounted;
  }

  /** The token of the board in a folder, mounting it when it is new. */
  tokenOf(dir: string): string {
    for (const [token, mounted] of this.boards) if (mounted.dir === dir) return token;
    this.scan();
    for (const [token, mounted] of this.boards) if (mounted.dir === dir) return token;
    throw new Refused(`${dir} is not a board of the workspace ${this.root}`, `move it under ${this.boardsDir}`);
  }

  projects(): { name: string; slug: string }[] {
    if (this.single || !existsSync(this.boardsDir)) return [];
    const projects: { name: string; slug: string }[] = [];
    for (const entry of readdirSync(this.boardsDir).sort()) {
      const dir = join(this.boardsDir, entry);
      if (!statSync(dir).isDirectory() || entry.startsWith(".") || existsSync(join(dir, "board.json"))) continue;
      let name = entry;
      try {
        name = (JSON.parse(readFileSync(join(dir, PROJECT_FILE), "utf8")) as { name?: string }).name || entry;
      } catch {
        name = entry;
      }
      projects.push({ name, slug: entry });
    }
    return projects;
  }

  private row(token: string) {
    const { app, dir, project } = this.board(token);
    return {
      token,
      title: app.store.board.title,
      project,
      archived: app.store.board.archived === true,
      pages: app.store.board.pages.length,
      editedAt: new Date(newest(dir)).toISOString(),
      dir,
    };
  }

  private rows() {
    const rows = [];
    for (const token of this.boards.keys()) rows.push(this.row(token));
    return rows;
  }

  private needWorkspace(): void {
    if (this.single) throw new Refused(`${this.root} is one board served alone; projects and new boards need a workspace`, "tabula init <dir>, then move boards into <dir>/boards/");
  }

  private projectDir(project: string): string {
    const dir = join(this.boardsDir, project);
    if (!existsSync(join(dir, PROJECT_FILE)) && !this.projects().some((p) => p.slug === project))
      throw new Refused(`no project ${project}`, `tabula project create "<name>"; projects are ${this.projects().map((p) => p.slug).join(", ") || "none yet"}`);
    return dir;
  }

  createProject(name: string): { name: string; slug: string } {
    this.needWorkspace();
    const folder = slug(name);
    if (!folder) throw new Refused(`a project name needs a letter or digit; got ${JSON.stringify(name)}`, 'tabula project create "NEB bands"');
    const dir = join(this.boardsDir, folder);
    if (existsSync(dir)) throw new Refused(`${relative(this.root, dir)} exists already (${existsSync(join(dir, "board.json")) ? "a board" : "a project"})`, "choose another name");
    mkdirSync(dir, { recursive: true });
    writeAtomic(join(dir, PROJECT_FILE), `${JSON.stringify({ name: name.trim() }, null, 2)}\n`);
    this.events.emit({ type: "workspace" });
    return { name: name.trim(), slug: folder };
  }

  createBoard(title: string, project: string | null, python?: string) {
    this.needWorkspace();
    const parent = project ? this.projectDir(project) : this.boardsDir;
    const base = slug(title) || "board";
    let folder = base;
    for (let n = 2; existsSync(join(parent, folder)); n++) folder = `${base}-${n}`;
    BoardStore.create(join(parent, folder), title, python);
    const token = this.tokenOf(join(parent, folder));
    this.events.emit({ type: "workspace" });
    return this.row(token);
  }

  moveBoard(token: string, project: string | null) {
    this.needWorkspace();
    const mounted = this.board(token);
    if (mounted.project === project) throw new Refused(`the board is already ${project ? `in ${project}` : "outside every project"}`, "nothing to move");
    const parent = project ? this.projectDir(project) : this.boardsDir;
    const target = join(parent, basename(mounted.dir));
    if (existsSync(target)) throw new Refused(`${relative(this.root, target)} exists already`, "rename one of the two boards first");
    void mounted.app.close();
    this.boards.delete(token);
    renameSync(mounted.dir, target);
    this.scan();
    this.events.emit({ type: "workspace" });
    return this.row(token);
  }

  private defineRoutes(): void {
    this.routes.on("GET", "/api/workspace", () => ({ name: this.name, root: this.root, single: this.single }));
    this.routes.on("GET", "/api/boards", () => this.rows());
    this.routes.on("POST", "/api/search", (_p, body) => this.search(text(body.query, "query", 'tabula search "<words>"')));
    this.routes.on("GET", "/api/projects", () => this.projects());
    this.routes.on("POST", "/api/projects", (_p, body) => this.createProject(text(body.name, "name", 'tabula project create "<name>"')));
    this.routes.on("POST", "/api/boards", (_p, body) =>
      this.createBoard(text(body.title, "title", 'tabula new --title "<title>"'), typeof body.project === "string" && body.project ? body.project : null, typeof body.python === "string" ? body.python : undefined),
    );
    this.routes.on("POST", "/api/boards/([0-9a-f]{8})/move", ([token], body) => this.moveBoard(token!, typeof body.project === "string" && body.project ? body.project : null));
    this.routes.on("POST", "/api/boards/([0-9a-f]{8})/(archive|unarchive)", ([token, action]) => {
      this.board(token!).app.store.setArchived(action === "archive");
      this.events.emit({ type: "workspace" });
      return this.row(token!);
    });
    this.routes.on("PATCH", "/api/boards/([0-9a-f]{8})", ([token], body) => {
      const { app } = this.board(token!);
      if (body.title !== undefined) app.store.setTitle(text(body.title, "title", 'tabula board set --title "<title>"'));
      if (body.look !== undefined && body.look !== "cards" && body.look !== "paper") throw new Refused(`look ${JSON.stringify(body.look)} is neither cards nor paper`, "tabula board set --look paper");
      app.store.setLook(body.look as "cards" | "paper" | undefined, typeof body.figureNumbers === "boolean" ? body.figureNumbers : undefined);
      app.emit({ type: "board" });
      this.events.emit({ type: "workspace" });
      return this.row(token!);
    });
    this.routes.on("POST", "/api/rescan", () => {
      this.scan();
      this.events.emit({ type: "workspace" });
      return this.rows();
    });
    this.routes.on("GET", "/api/read-only", () => ({ secret: this.secret, direct: this.direct ? { host: this.direct.host, port: this.direct.port } : null }));
    this.routes.on("POST", "/api/read-only/direct", async (_p, body) => this.serveDirect(text(body.host, "host", "tabula link, from an ssh session")));
    this.routes.on("POST", "/api/loaded", (_p, body) => {
      const port = Number(body.port);
      this.loads.set(port, (this.loads.get(port) ?? 0) + 1);
      console.log(`${new Date().toISOString()} ${typeof body.page === "string" ? body.page : "/"} loaded: ${typeof body.how === "string" ? body.how : "unknown"}${body.discarded ? ", after the browser discarded the tab" : ""}`);
      return { ok: true };
    });
    this.routes.on("POST", "/api/open-port", () => this.openRelay());
    this.routes.on("POST", "/api/open-port/wait", async (_p, body) => {
      const port = Number(body.port);
      const deadline = Date.now() + Math.min(Number(body.ms) || 6000, 20_000);
      while (Date.now() < deadline) {
        if ((this.loads.get(port) ?? 0) > 0) return { loaded: true };
        await new Promise((r) => setTimeout(r, 200));
      }
      return { loaded: false };
    });
  }

  /** A fresh loopback port that relays bytes to this server, for a VS Code forward no earlier open has spoiled. */
  private openRelay(): Promise<{ port: number }> {
    return new Promise((done, fail) => {
      const relay = createTcpServer((socket) => {
        const upstream = connect(this.port, "127.0.0.1");
        socket.pipe(upstream).pipe(socket);
        socket.on("error", () => upstream.destroy());
        upstream.on("error", () => socket.destroy());
      });
      relay.on("error", fail);
      relay.listen(0, "127.0.0.1", () => {
        const address = relay.address();
        done({ port: typeof address === "object" && address ? address.port : 0 });
      });
    });
  }

  /** The read-only address on `host` as well, at the loopback port's number when it is free there. */
  private async serveDirect(host: string): Promise<{ host: string; port: number }> {
    if (this.direct && this.direct.host === host) return { host, port: this.direct.port };
    if (this.direct) throw new Refused(`the read-only address is already served on ${this.direct.host}`, "tabula stop, then tabula serve, to serve it on another");
    const server = createServer((req, res) => void this.handle(req, res, true));
    const listen = (port: number) =>
      new Promise<number>((done, fail) => {
        server.once("error", fail);
        server.listen(port, host, () => {
          server.off("error", fail);
          const address = server.address();
          done(typeof address === "object" && address ? address.port : port);
        });
      });
    const port = await listen(this.port).catch(() => listen(0));
    this.direct = { server, host, port };
    return { host, port };
  }

  /** A request on the read-only address, `path` being what follows the secret: GET on a board, and nothing else. */
  private async readOnly(req: IncomingMessage, res: ServerResponse, path: string): Promise<void> {
    const head = path.split("/")[1] ?? "";
    const mounted = TOKEN.test(head) ? this.boards.get(head) : undefined;
    if (!mounted) return notFound(res, path, req.method);
    if (req.method !== "GET" && req.method !== "HEAD") return forbidden(res, "this address is read-only: it shows the board and changes nothing", `change the board from its own address: tabula open ${mounted.dir}`);
    const rest = path.slice(head.length + 1) || "/";
    if (await mounted.app.handle(req, res, rest)) return;
    if (rest.startsWith("/api/")) return notFound(res, path, req.method);
    return sendFile(res, WEB_DIST, "index.html", true);
  }

  private async handle(req: IncomingMessage, res: ServerResponse, direct = false): Promise<void> {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const path = decodeURIComponent(url.pathname);
    if (path.startsWith(`/${this.secret}/`)) return this.readOnly(req, res, path.slice(this.secret.length + 1));
    if (direct) return path.startsWith("/assets/") && req.method === "GET" ? sendFile(res, WEB_DIST, path.slice(1)) : notFound(res, path, req.method);
    const head = path.split("/")[1] ?? "";
    if (TOKEN.test(head)) {
      const rest = path.slice(head.length + 1) || "/";
      const mounted = this.boards.get(head);
      if (mounted && (await mounted.app.handle(req, res, rest))) return;
      if (rest.startsWith("/api/")) return notFound(res, path, req.method);
      return sendFile(res, WEB_DIST, "index.html", true);
    }
    if (path === "/api/events") return this.events.listen(res);
    if (path.startsWith("/api/")) {
      if (await this.routes.answer(req, res, path)) return;
      return notFound(res, path, req.method);
    }
    return sendFile(res, WEB_DIST, path === "/" ? "index.html" : path.slice(1), true);
  }

  async close(): Promise<void> {
    this.events.close();
    for (const mounted of this.boards.values()) await mounted.app.close();
    this.direct?.server.close();
    this.http?.close();
  }

  listen(port: number): Promise<number> {
    return new Promise((done, fail) => {
      this.http = createServer((req, res) => void this.handle(req, res));
      this.http.on("error", fail);
      this.http.listen(port, "127.0.0.1", () => {
        const address = this.http!.address();
        this.port = typeof address === "object" && address ? address.port : port;
        done(this.port);
      });
    });
  }
}
