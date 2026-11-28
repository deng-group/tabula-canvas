/**
 * The `tabula` command. Every verb that changes a board goes through the board's running server, so the browser
 * sees the change at once and two writers never race on the files.
 */
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, openSync, readFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { fileURLToPath } from "node:url";
import { Refused } from "../core/board.js";
import { initWorkspace, workspaceOf, WorkspaceServer } from "../server/workspace.js";
import { BoardStore, writeAtomic } from "../server/store.js";
import { openOnDevice } from "./vscode.js";
import { homedir, hostname } from "node:os";

const MANUAL = fileURLToPath(new URL("../../skill/SKILL.md", import.meta.url));

const HELP = `tabula: a canvas of live cards driven by page variables

  tabula                                       the same as tabula home; tabula --help prints this
  tabula home [dir]                            serve the default workspace (\$TABULA_HOME, else ~/tabula-boards) and open its home page
  tabula init [dir] [--title NAME]             make a workspace: a folder of boards, sorted into projects
  tabula new --title <title> [--into PROJECT]  a new board in the workspace (its server running), on the page grid
  tabula new <dir> --title <title>             a new board in a folder of your choosing
  tabula serve [dir] [--port N] [--open]       start the server (port 4321 when free) of the workspace (or the lone board) holding dir
  tabula open [dir] [--read-only]              open a board, or the workspace's home page, on your device through VS Code or your ssh session;
                                               --read-only opens the board's read-only address instead
  tabula link [dir]                            the board's read-only address: it shows the board and changes nothing,
                                               served on the address your ssh came in on; it lasts until the server stops
  tabula stop [dir]                            stop that server
  tabula boards                                every board of the workspace: token, title, project, archived
  tabula project create <name> | list          projects: folders that hold boards
  tabula board move --into <project> | --out   move this board into a project or out of every project
  tabula board archive | unarchive             hide the board from the home page, or show it again
  tabula board set --title <title>
  tabula board set --look paper|cards          paper: no card border, background or title bar, a white page, titles as captions
  tabula board set --figure-numbers | --no-figure-numbers   captions of figure cards read "Fig. 1. <title>", in page order
  tabula show                                  the board as JSON: pages, variables, cards and their state

  tabula page add <id> --title <title>
  tabula page set <id> --title <title>
  tabula page rm <id>                          take the page off the board (its folder goes to .tabula/trash/)
  tabula page move <id> --before <id> | --last put a page before another one, or last (a plan's page order also sets it)
  tabula var add <name> --number MIN,MAX[,STEP] --value V [--page P] [--x X --y Y --w W --h H | --no-control]
  tabula var add <name> --choice A,B,C --value V [--page P] [...]
                                               a variable and its control (slider or select) as a card on the canvas;
                                               without --x/--y the control goes below the page's cards
  tabula control add <id> --var <name> --x X --y Y --w W --h H [--page P]   another control for a variable
  tabula var set <name> <value> [--page P]
  tabula card add <id> --script <file.py> | --html <file.html> [placing] [--w W] [--h H] [--title T] [--depends a,b] [--bind c] [--timeout S]
                 [--collapsed] [--fixed] [--link TARGET] [--page P]
                                               a card takes the height of its output (HTML, table, image) and the cards
                                               below it move to keep their gaps; --fixed keeps --h; --collapsed shows the
                                               title alone and opens the output over the cards around it on a click
  tabula card set <id> [any card add option, --no-collapsed, --no-fixed] [--page P]
  tabula text add <id> --text <markdown> | --file notes.md [placing] [--w W] [--link TARGET] [--page P]
                                               a text block in Markdown: lists, headings, tables, code, $math$,
                                               citations in any form ([@doi:..], bare DOIs, arXiv:, pmid:, [@pb:..])
  tabula text set <id> --text <markdown> [--page P]
  tabula code add <id> --file <path> | --text <code> [--lang L] [placing] [--w W] [--title T] [--page P]
                                               a code block: the file (followed: it changes when the file does) or the
                                               text, highlighted; the language comes from the file's extension or --lang
  tabula code set <id> [any code add option] [--page P]
  tabula embed add <id> --url <address> | --file <path> [placing] [--w W] [--h H] [--title T] [--page P]
                                               a PDF, a YouTube video or any page in a frame, with no script
  tabula embed set <id> [any embed add option] [--page P]
  tabula button add <id> --label <words> --link TARGET [placing] [--w W --h H] [--page P]
                                               a button that goes to its link in one click
  tabula button set <id> [any button add option] [--page P]
  tabula paper add <id> --cite <DOI | arXiv:.. | pmid:.. | isbn:.. | pb:<paperbank id> | BibTeX key> [--collapsed]
  tabula section add <id> --title T --x X --y Y --w W --h H   a titled region behind cards; moving it moves them
  tabula card rm <id> [--page P]               any card; it goes to the trash
  tabula card restore <id> [--page P]          bring the last trashed card of that id back
  tabula trash | trash restore <name>          what is in the trash, and bring one back
  tabula card run <id> [--page P]              run again, ignoring the cache
  Placing: --below <card> | --right-of <card> | --stack <name> [--gap G] | --x X --y Y; without any, below every card.
  --step N gives a reading order (the arrow keys walk it); --html <file.html> makes a static card that follows its file.

  tabula apply plan.json [--prune]             make or change pages, variables, stacks, cards and arrows in one call
  tabula outline                               one line per card: id, kind, box, stack, step, link, state
  tabula trace [--json]                        each script card's script and inputs with their sha256, and the inputs
                                               changed since it ran (a script lists its inputs as "inputs": [paths])
  tabula space --at <card> --right N | --down N   make room: move every card and section right of the card whose rows meet
                                               its rows N columns right, or below it whose columns meet its columns N rows
                                               down; --at col:N (a column line) or row:N (a row line) moves everything past
                                               the line; a moved section takes its cards; nothing else moves
  tabula migrate-grid                          put the board on the grid: every card snapped, a card that would land on
                                               another left where it is and reported; nothing else changes
  tabula check [--json]                        overlaps, cut-off content, pages past the screen, broken links, failed or stale cards, missing files and
                                               unresolved citations, each with its fix; exit 1 if any
  tabula shot [--page P] [--card C]            a PNG of the page or one card, as the browser shows it
  tabula settle [--page P]                     load each page (or one) headless so every card takes the height of its
                                               content; run it after building a board without a browser open, then check
  tabula stack set <name> <a,b,c> [--gap G] | stack rm <name>   a column of cards, kept in line as they grow
  tabula arrange <a,b,c> [--columns N]         deal cards into N columns, each card into the shortest
  tabula arrow add <from> <to> [--title label] | arrow rm <id>
  tabula group add <id> <a,b,c> [--title T]    cards that select and move together, as grouped objects in a slide editor
  tabula group rm <id>                         ungroup: the group goes, its cards stay
  tabula group move <id> --x X --y Y           every member moves by the same offset, the group's top-left corner landing on X, Y
  tabula group add <id> <a,b,c> --thread T [--after ITEM]   put the new group in thread T, after that group or card (else last)
  tabula group move <id> --thread T [--after ITEM]          move a group to another thread, or within its thread
  tabula card set <id> --thread T [--after ITEM]            put a card in no group into thread T (a group of one)
  tabula thread add <id> --title T [--after THREAD | --first]   a thread: a column (a topic or subtopic) of groups, laid out top to bottom
  tabula thread set <id> --title T | thread rm <id> | thread move <id> --after THREAD | --first
  tabula search "<words>"                      cards of every board of the workspace by their words
  tabula refs [--format bibtex|ris]            every citation on the board, as BibTeX or RIS

  Grid: every board has "grid" in board.json (migrate-grid puts an older one on it): 12 columns of 96, gutters 24, margins 12 (1440 wide) and an 8-unit row.
  An agent's box (card add/set, apply) snaps to it, its width to a standard span (3, 4, 6, 8 or 12 columns: 336, 456,
  696, 936, 1416), and is refused if it would overlap a card; the refusal names the nearest free cell and the
  tabula space command that makes room. The user's drags snap and may overlap; such cards are marked user-placed and
  check lists their overlaps without counting them. A card that grows pushes only the cards of its own section or
  stack; with no room below, it stays and check reports it cut off with the space command that frees it.

  A link (--link, on any card) is https://..., <page>, <page>/<card>, <board token>, <board token>/<page> or
  <board token>/<page>/<card>; the card shows a link icon beside its title that goes there.

  tabula comments [--open]                     every comment, or with --open the Queue: those waiting for an agent, top first
  tabula comment add [--region X,Y,W,H] --text <message> [--page P] [--as NAME]   no region: on the whole page
  tabula comment reply <id> --text <message> [--as NAME]
  tabula watch [--once]                        one JSON line per comment or reply the user writes

  tabula manual                                the agent manual (the skill), printed
  tabula skill install [--claude|--agents|--dir DIR]   the manual as the skill \`tabula\` (default ~/.claude/skills/tabula)

The board is --board <dir>, else $TABULA_BOARD, else the nearest folder above the working directory holding board.json.
A card script reads {"variables", "page", "card", "out_dir", "board_dir"} on stdin, writes files into out_dir and prints
one last stdout line: {"image": "<file>"}, {"html": "<file>"} or {"table": {"columns": [...], "rows": [[...]]}}.
`;

const OPTIONS = {
  board: { type: "string" },
  title: { type: "string" },
  port: { type: "string" },
  open: { type: "boolean" },
  "read-only": { type: "boolean" },
  foreground: { type: "boolean" },
  page: { type: "string" },
  number: { type: "string" },
  choice: { type: "string" },
  value: { type: "string" },
  script: { type: "string" },
  x: { type: "string" },
  y: { type: "string" },
  w: { type: "string" },
  h: { type: "string" },
  depends: { type: "string" },
  bind: { type: "string" },
  timeout: { type: "string" },
  region: { type: "string" },
  text: { type: "string" },
  as: { type: "string" },
  once: { type: "boolean" },
  var: { type: "string" },
  "no-control": { type: "boolean" },
  into: { type: "string" },
  out: { type: "boolean" },
  claude: { type: "boolean" },
  agents: { type: "boolean" },
  dir: { type: "string" },
  help: { type: "boolean" },
  link: { type: "string" },
  collapsed: { type: "boolean" },
  fixed: { type: "boolean" },
  label: { type: "string" },
  url: { type: "string" },
  file: { type: "string" },
  html: { type: "string" },
  below: { type: "string" },
  "right-of": { type: "string" },
  stack: { type: "string" },
  gap: { type: "string" },
  step: { type: "string" },
  cite: { type: "string" },
  columns: { type: "string" },
  prune: { type: "boolean" },
  before: { type: "string" },
  look: { type: "string" },
  "figure-numbers": { type: "boolean" },
  "no-figure-numbers": { type: "boolean" },
  last: { type: "boolean" },
  thread: { type: "string" },
  after: { type: "string" },
  first: { type: "boolean" },
  format: { type: "string" },
  card: { type: "string" },
  json: { type: "boolean" },
  at: { type: "string" },
  lang: { type: "string" },
  right: { type: "string" },
  down: { type: "string" },
} as const;

type Values = ReturnType<typeof parse>["values"];

/** `--x -90` reads as two flags to parseArgs; a negative number after a numeric option is that option's value. */
function joinNegatives(args: string[]): string[] {
  const joined: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const next = args[i + 1];
    if (["--x", "--y", "--w", "--h", "--region"].includes(args[i]!) && next !== undefined && /^-\d/.test(next)) {
      joined.push(`${args[i]}=${next}`);
      i += 1;
    } else joined.push(args[i]!);
  }
  return joined;
}

function parse(args: string[]) {
  return parseArgs({ args: joinNegatives(args), options: OPTIONS, allowPositionals: true, allowNegative: true, strict: true });
}

/** The board folder at or above `from`, or null. */
function boardAbove(from: string): string | null {
  let dir = from;
  while (true) {
    if (existsSync(join(dir, "board.json"))) return dir;
    const up = dirname(dir);
    if (up === dir) return null;
    dir = up;
  }
}

function findBoard(values: Values, given?: string): string {
  const from = given ? resolve(given) : values.board ? resolve(values.board) : process.env.TABULA_BOARD ? resolve(process.env.TABULA_BOARD) : process.cwd();
  const board = boardAbove(from);
  if (!board) throw new Refused(`no board at ${from}: no board.json there or above it`, "tabula new <dir> --title <title>, or pass --board <dir>");
  return board;
}

/** What a server serves for a folder: its workspace when it is in one, else the board it is in. */
function servedRoot(from: string): string {
  const workspace = workspaceOf(from);
  if (workspace) return workspace;
  const board = boardAbove(from);
  if (!board) throw new Refused(`${from} is in no workspace and no board`, `tabula init ${from}  # a workspace, or tabula new ${from} --title "<title>"`);
  return board;
}

function findRoot(values: Values, given?: string): string {
  return servedRoot(given ? resolve(given) : values.board ? resolve(values.board) : process.env.TABULA_BOARD ? resolve(process.env.TABULA_BOARD) : process.cwd());
}

/** The default workspace `tabula home` opens: $TABULA_HOME, else ~/tabula-boards, made on first use. */
function homeWorkspace(given?: string): string {
  const root = given ? resolve(given) : process.env.TABULA_HOME ? resolve(process.env.TABULA_HOME) : join(homedir(), "tabula-boards");
  const found = workspaceOf(root);
  if (found) return found;
  initWorkspace(root, "tabula");
  process.stdout.write(`made the workspace ${root}\n`);
  return root;
}

function serverFile(root: string): string {
  return join(root, ".tabula", "server.json");
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function runningBase(root: string): Promise<string | null> {
  if (!existsSync(serverFile(root))) return null;
  const { port, pid } = JSON.parse(readFileSync(serverFile(root), "utf8")) as { port: number; pid: number };
  if (!alive(pid)) return null;
  const base = `http://127.0.0.1:${port}`;
  const res = await fetch(`${base}/api/workspace`, { signal: AbortSignal.timeout(5000) }).catch(() => null);
  return res?.ok ? base : null;
}

async function base(root: string): Promise<string> {
  const found = await runningBase(root);
  if (!found) throw new Refused(`no tabula server is running for ${root}`, `tabula serve ${root}`);
  return found;
}

async function request(url: string, method: string, body?: unknown): Promise<unknown> {
  const res = await fetch(url, { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  const answer = (await res.json()) as { error?: string; fix?: string };
  if (!res.ok) throw new Refused(answer.error ?? `HTTP ${res.status}`, answer.fix ?? "tabula --help");
  return answer;
}

/** A call to the workspace server itself: boards, projects. */
async function workspaceCall(root: string, method: string, path: string, body?: unknown): Promise<unknown> {
  return request(`${await base(root)}${path}`, method, body);
}

/** The token of a board, read from its board.json; a board the server has not seen yet is mounted first. */
async function tokenOf(board: string): Promise<string> {
  const read = () => (JSON.parse(readFileSync(join(board, "board.json"), "utf8")) as { token?: string }).token;
  if (!read()) await workspaceCall(servedRoot(board), "POST", "/api/rescan");
  const token = read();
  if (!token) throw new Refused(`${board} has no token and the server did not give it one`, `tabula serve ${servedRoot(board)}`);
  return token;
}

/** A call to one board's app, at `/<token>/api/...`. */
async function call(board: string, method: string, path: string, body?: unknown): Promise<unknown> {
  return request(`${await base(servedRoot(board))}/${await tokenOf(board)}${path}`, method, body);
}

function need<T>(value: T | undefined, what: string, fix: string): T {
  if (value === undefined) throw new Refused(`${what} is missing`, fix);
  return value;
}

function numberOf(raw: string | undefined, name: string): number | undefined {
  if (raw === undefined) return undefined;
  const value = Number(raw);
  if (!Number.isFinite(value)) throw new Refused(`--${name} must be a number; got ${raw}`, `--${name} 0`);
  return value;
}

function listOf(raw: string | undefined): string[] | undefined {
  if (raw === undefined) return undefined;
  const items: string[] = [];
  for (const item of raw.split(",")) if (item.trim()) items.push(item.trim());
  return items;
}

async function pageOf(board: string, values: Values): Promise<string> {
  if (values.page) return values.page;
  const view = (await call(board, "GET", "/api/board")) as { pages: { id: string }[] };
  if (view.pages.length === 1) return view.pages[0]!.id;
  throw new Refused(`the board has ${view.pages.length} pages; say which`, `--page <one of ${view.pages.map((p) => p.id).join(", ") || "none: tabula page add <id> --title <title>"}>`);
}

function cardFields(values: Values): Record<string, unknown> {
  const fields: Record<string, unknown> = {};
  for (const key of ["x", "y", "w", "h", "timeout"] as const) {
    const value = numberOf(values[key], key);
    if (value !== undefined) fields[key] = value;
  }
  if (values.title !== undefined) fields.title = values.title;
  if (values.link !== undefined) fields.link = values.link || null;
  if (values.below !== undefined) fields.below = values.below;
  if (values["right-of"] !== undefined) fields.rightOf = values["right-of"];
  if (values.stack !== undefined) fields.stack = values.stack || null;
  const gap = numberOf(values.gap, "gap");
  if (gap !== undefined) fields.gap = gap;
  const step = numberOf(values.step, "step");
  if (step !== undefined) fields.step = step;
  if (values.cite !== undefined) fields.cite = values.cite;
  if (values.html !== undefined) {
    if (!existsSync(values.html)) throw new Refused(`no file ${values.html}`, "--html <path to an existing .html file>");
    fields.embed = resolve(values.html);
  }
  if (values.collapsed !== undefined) fields.collapsed = values.collapsed;
  if (values.fixed !== undefined) fields.fixed = values.fixed;
  if (values.label !== undefined) fields.button = values.label;
  if (values.url !== undefined && values.file !== undefined) throw new Refused("an embed is --url or --file, not both", "--url https://... or --file <path>");
  if (values.url !== undefined) fields.embed = values.url;
  if (values.file !== undefined) {
    if (!existsSync(values.file)) throw new Refused(`no file ${values.file}`, "--file <path to an existing file>");
    fields.embed = resolve(values.file);
  }
  const depends = listOf(values.depends);
  if (depends) fields.depends = depends;
  const bind = listOf(values.bind);
  if (bind) fields.bind = bind;
  if (values.script !== undefined) {
    if (!existsSync(values.script)) throw new Refused(`no script file ${values.script}`, "--script <path to an existing .py file>");
    fields.script = readFileSync(values.script, "utf8");
  }
  return fields;
}

/** The highlighting language of a file, by its extension; plaintext when unknown. */
const LANGUAGES: Record<string, string> = {
  py: "python",
  ts: "typescript",
  tsx: "typescript",
  js: "javascript",
  mjs: "javascript",
  sh: "bash",
  bash: "bash",
  pbs: "bash",
  json: "json",
  toml: "ini",
  ini: "ini",
  yaml: "yaml",
  yml: "yaml",
  md: "markdown",
  c: "c",
  h: "c",
  cpp: "cpp",
  cc: "cpp",
  hpp: "cpp",
  f90: "fortran",
  f: "fortran",
  jl: "julia",
  r: "r",
  sql: "sql",
  html: "xml",
  xml: "xml",
  css: "css",
  rs: "rust",
  go: "go",
  tex: "latex",
};

function languageOf(path: string): string {
  const extension = basename(path).split(".").pop()?.toLowerCase() ?? "";
  return LANGUAGES[extension] ?? "plaintext";
}

function print(value: unknown): void {
  process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
}

/** The port a server takes when none is given, so an ssh config can forward it (`LocalForward 4321 127.0.0.1:4321`); a random one when taken. */
const DEFAULT_PORT = 4321;

async function serve(root: string, values: Values, path = ""): Promise<string> {
  if (values.foreground) {
    const server = new WorkspaceServer(root);
    const asked = numberOf(values.port, "port");
    const port = asked !== undefined ? await server.listen(asked) : await server.listen(DEFAULT_PORT).catch(() => server.listen(0));
    mkdirSync(join(root, ".tabula"), { recursive: true });
    writeAtomic(serverFile(root), `${JSON.stringify({ port, pid: process.pid, started: new Date().toISOString() })}\n`);
    process.stdout.write(`tabula serving ${root} on http://127.0.0.1:${port}/\n`);
    process.on("SIGTERM", () => void server.close().finally(() => process.exit(0)));
    return `http://127.0.0.1:${port}`;
  }
  let found = await runningBase(root);
  if (found) process.stdout.write(`already serving ${root} on ${found}/\n`);
  else {
    new WorkspaceServer(root);
    mkdirSync(join(root, ".tabula"), { recursive: true });
    const log = openSync(join(root, ".tabula", "server.log"), "a");
    const main = fileURLToPath(import.meta.url);
    const args = [main, "serve", root, "--foreground", ...(values.port ? ["--port", values.port] : [])];
    const child = spawn(process.execPath, args, { detached: true, stdio: ["ignore", log, log] });
    child.unref();
    for (let i = 0; i < 100 && !found; i++) {
      await new Promise((r) => setTimeout(r, 200));
      if (!alive(child.pid!)) break;
      found = await runningBase(root);
    }
    if (!found) throw new Refused(`the server did not start; its log is ${join(root, ".tabula", "server.log")}`, `tabula serve ${root} --foreground  # to see the error`);
    process.stdout.write(`tabula serving ${root} on ${found}/ (pid ${child.pid}, log ${join(root, ".tabula", "server.log")})\n`);
  }
  if (values.open) await openOnDevice(found, path);
  return found;
}

async function stop(root: string): Promise<void> {
  if (!existsSync(serverFile(root))) throw new Refused(`no server record for ${root}`, `tabula serve ${root}`);
  const { pid } = JSON.parse(readFileSync(serverFile(root), "utf8")) as { pid: number };
  if (!alive(pid)) {
    process.stdout.write(`the server (pid ${pid}) had already stopped\n`);
    return;
  }
  process.kill(pid, "SIGTERM");
  for (let i = 0; i < 150 && alive(pid); i++) await new Promise((r) => setTimeout(r, 100));
  if (alive(pid)) throw new Refused(`pid ${pid} is still running after SIGTERM`, `kill -9 ${pid}`);
  process.stdout.write(`stopped the server (pid ${pid})\n`);
}

/** The page `tabula open` shows for a folder: the board's `/<token>/` inside a board, the home page otherwise. */
async function pathFor(from: string): Promise<string> {
  const board = boardAbove(from);
  const workspace = workspaceOf(from);
  if (board && (!workspace || board.startsWith(workspace + "/"))) return `${await tokenOf(board)}/`;
  return "";
}

/** `pathFor` once the server runs, since a board's token may be written by the server on its first start. */
async function pathAfterStart(root: string, from: string): Promise<string> {
  const board = boardAbove(from);
  if (!board || (root !== board && !board.startsWith(root + "/"))) return "";
  const read = (JSON.parse(readFileSync(join(board, "board.json"), "utf8")) as { token?: string }).token;
  if (read) return `${read}/`;
  new WorkspaceServer(root);
  return `${(JSON.parse(readFileSync(join(board, "board.json"), "utf8")) as { token: string }).token}/`;
}

/** The board's read-only path on its server, `<secret>/<token>/`. */
async function readOnlyPath(board: string): Promise<string> {
  const { secret } = (await workspaceCall(servedRoot(board), "GET", "/api/read-only")) as { secret: string };
  return `${secret}/${await tokenOf(board)}/`;
}

/** The address the user's ssh landed on (the third field of SSH_CONNECTION), after cavitas's reach; "" off ssh. */
function sshHost(): string {
  const fields = (process.env.SSH_CONNECTION ?? "").split(" ");
  return fields.length === 4 ? fields[2]! : "";
}

async function link(board: string): Promise<void> {
  const root = servedRoot(board);
  const path = await readOnlyPath(board);
  const port = new URL(await base(root)).port;
  const title = ((await call(board, "GET", "/api/board")) as { title: string }).title;
  const lines = [`the read-only address of "${title}": it shows the board and changes nothing, and it lasts until the server stops`];
  const host = sshHost();
  if (host) {
    const direct = (await workspaceCall(root, "POST", "/api/read-only/direct", { host })) as { host: string; port: number };
    lines.push(`  http://${direct.host}:${direct.port}/${path}`, "served on the address your ssh came in on; the address is the secret, so treat it as one. If nothing answers, forward the port:");
  } else lines.push("forward the port, then open the address:");
  lines.push(`  ssh -L ${port}:127.0.0.1:${port} ${hostname()}`, `  http://localhost:${port}/${path}`);
  process.stdout.write(`${lines.join("\n")}\n`);
}

async function watch(board: string, once: boolean): Promise<void> {
  const res = await fetch(`${await base(servedRoot(board))}/${await tokenOf(board)}/api/events`);
  if (!res.body) throw new Refused("the server sent no event stream", `tabula serve ${board}`);
  const decoder = new TextDecoder();
  let buffer = "";
  for await (const chunk of res.body) {
    buffer += decoder.decode(chunk as Uint8Array, { stream: true });
    let end = buffer.indexOf("\n\n");
    while (end >= 0) {
      const frame = buffer.slice(0, end);
      buffer = buffer.slice(end + 2);
      end = buffer.indexOf("\n\n");
      if (!frame.startsWith("data: ")) continue;
      const event = JSON.parse(frame.slice(6)) as { type: string; shotPending?: boolean; comment?: { id: string; page: string; cards: string[]; region: number[]; status: string }; message?: { author: string; text: string; shot?: string } | null };
      if (event.type !== "comment" || event.shotPending || !event.comment || !event.message || event.message.author !== "user") continue;
      const comment = event.comment;
      const shot = event.message.shot ? join(board, ".tabula", "comments", comment.id, event.message.shot) : null;
      process.stdout.write(`${JSON.stringify({ comment: comment.id, page: comment.page, cards: comment.cards, region: comment.region, text: event.message.text, shot, reply: `tabula comment reply ${comment.id} --text "<answer>"` })}\n`);
      if (once) process.exit(0);
    }
  }
}

async function main(argv: string[]): Promise<void> {
  const { values, positionals } = parse(argv);
  const [verb, sub, ...rest] = positionals;
  if (values.help) {
    process.stdout.write(HELP);
    return;
  }
  if (!verb) {
    await serve(homeWorkspace(), { ...values, open: true });
    return;
  }
  if (verb === "new") {
    const title = need(values.title, "--title", 'tabula new [dir] --title "<title>" [--project P]');
    if (!sub) {
      const root = findRoot(values);
      return print(await workspaceCall(root, "POST", "/api/boards", { title, project: values.into ?? null }));
    }
    const dir = resolve(sub);
    BoardStore.create(dir, title);
    const root = workspaceOf(dir);
    if (root && (await runningBase(root))) await workspaceCall(root, "POST", "/api/rescan");
    process.stdout.write(`made board ${dir}; next: tabula serve ${root ?? dir}\n`);
    return;
  }
  if (verb === "init") {
    const dir = resolve(sub ?? ".");
    initWorkspace(dir, values.title ?? basename(dir));
    process.stdout.write(`made the workspace ${dir}; boards go under ${join(dir, "boards")}; next: tabula serve ${dir}\n`);
    return;
  }
  if (verb === "manual") {
    process.stdout.write(readFileSync(MANUAL, "utf8"));
    return;
  }
  if (verb === "skill") {
    if (sub !== "install") throw new Refused("skill takes install", "tabula skill install [--claude|--agents|--dir DIR]");
    const base = values.dir ? resolve(values.dir) : join(homedir(), values.agents ? ".agents" : ".claude", "skills");
    const folder = join(base, "tabula");
    mkdirSync(folder, { recursive: true });
    writeAtomic(join(folder, "SKILL.md"), readFileSync(MANUAL, "utf8"));
    return print({ installed: join(folder, "SKILL.md") });
  }
  if (verb === "home") {
    const root = homeWorkspace(sub);
    await serve(root, { ...values, open: true });
    return;
  }
  if (verb === "serve") {
    const from = sub ? resolve(sub) : values.board ? resolve(values.board) : process.cwd();
    const root = servedRoot(from);
    await serve(root, values, values.open ? await pathAfterStart(root, from) : "");
    return;
  }
  if (verb === "stop") return stop(findRoot(values, sub));
  if (verb === "open") {
    const from = sub ? resolve(sub) : values.board ? resolve(values.board) : process.cwd();
    const root = servedRoot(from);
    const path = values["read-only"] ? await readOnlyPath(findBoard(values, sub)) : await pathFor(from);
    process.exitCode = (await openOnDevice(await base(root), path)) ? 0 : 1;
    return;
  }
  if (verb === "link") return link(findBoard(values, sub));
  if (verb === "boards") return print(await workspaceCall(findRoot(values, sub), "GET", "/api/boards"));
  if (verb === "project") {
    const root = findRoot(values);
    if (sub === "create") return print(await workspaceCall(root, "POST", "/api/projects", { name: need(rest[0], "the project name", 'tabula project create "<name>"') }));
    if (sub === "list") return print(await workspaceCall(root, "GET", "/api/projects"));
  }
  const board = findBoard(values);
  if (verb === "board") {
    const root = servedRoot(board);
    const token = await tokenOf(board);
    if (sub === "move") {
      if (!values.into && !values.out) throw new Refused("say where: --into <project> or --out", "tabula board move --into <project>");
      return print(await workspaceCall(root, "POST", `/api/boards/${token}/move`, { project: values.out ? null : values.into }));
    }
    if (sub === "archive" || sub === "unarchive") return print(await workspaceCall(root, "POST", `/api/boards/${token}/${sub}`, {}));
    if (sub === "set") {
      const patch: Record<string, unknown> = {};
      if (values.title) patch.title = values.title;
      if (values.look) patch.look = values.look;
      if (values["figure-numbers"]) patch.figureNumbers = true;
      if (values["no-figure-numbers"]) patch.figureNumbers = false;
      if (!Object.keys(patch).length) throw new Refused("say what to set", 'tabula board set --title "<title>" | --look paper|cards | --figure-numbers | --no-figure-numbers');
      return print(await workspaceCall(root, "PATCH", `/api/boards/${token}`, patch));
    }
  }
  if (verb === "show") return print(await call(board, "GET", "/api/board"));
  if (verb === "watch") return watch(board, !!values.once);
  if (verb === "page") {
    const id = need(rest[0], "the page id", `tabula page ${sub ?? "add"} <id> --title <title>`);
    if (sub === "rm") return print(await call(board, "DELETE", `/api/pages/${id}`));
    if (sub === "move") {
      if (!values.before && !values.last) throw new Refused("say where: --before <page> or --last", `tabula page move ${id} --before <page>`);
      return print(await call(board, "POST", `/api/pages/${id}/move`, { before: values.last ? null : values.before }));
    }
    const title = need(values.title, "--title", `tabula page ${sub} ${id} --title <title>`);
    if (sub === "add") return print(await call(board, "POST", "/api/pages", { id, title }));
    if (sub === "set") return print(await call(board, "PATCH", `/api/pages/${id}`, { title }));
  }
  if (verb === "var") {
    const name = need(rest[0], "the variable name", `tabula var ${sub ?? "add"} <name> ...`);
    const page = await pageOf(board, values);
    if (sub === "add") {
      const value = need(values.value, "--value", `tabula var add ${name} ... --value <start>`);
      let variable: Record<string, unknown>;
      if (values.number) {
        const parts = values.number.split(",");
        if (parts.length < 2) throw new Refused("--number is MIN,MAX or MIN,MAX,STEP", `tabula var add ${name} --number 0,20,1 --value 0`);
        variable = { type: "number", min: numberOf(parts[0], "number"), max: numberOf(parts[1], "number"), value: numberOf(value, "value") };
        if (parts[2]) variable.step = numberOf(parts[2], "number");
      } else if (values.choice) variable = { type: "choice", options: listOf(values.choice), value };
      else throw new Refused("a variable is --number MIN,MAX[,STEP] or --choice A,B,C", `tabula var add ${name} --number 0,20 --value 0`);
      const box: Record<string, number> = {};
      for (const key of ["x", "y", "w", "h"] as const) {
        const value = numberOf(values[key], key);
        if (value !== undefined) box[key] = value;
      }
      return print(await call(board, "POST", `/api/pages/${page}/variables`, { name, variable, place: values["no-control"] ? false : box }));
    }
    if (sub === "set") {
      const raw = need(rest[1], "the value", `tabula var set ${name} <value>`);
      const number = Number(raw);
      return print(await call(board, "PUT", `/api/pages/${page}/variables/${name}`, { value: raw.trim() !== "" && Number.isFinite(number) ? number : raw, from: "cli" }));
    }
  }
  if (verb === "card") {
    const id = need(rest[0], "the card id", `tabula card ${sub ?? "add"} <id> ...`);
    const page = await pageOf(board, values);
    if (sub === "add") {
      const fields = cardFields(values);
      if (fields.script === undefined && fields.embed === undefined) throw new Refused("a card needs --script <file.py> or --html <file.html>", `tabula card add ${id} --script <file.py> [--below <card> | --stack <name> | --x X --y Y] [--w W]`);
      return print(await call(board, "POST", `/api/pages/${page}/cards`, { id, ...fields }));
    }
    if (sub === "set") {
      const fields = cardFields(values);
      if (values.thread) await call(board, "POST", `/api/pages/${page}/items/${id}/move`, { thread: values.thread, ...(values.after ? { after: values.after } : {}) });
      if (values.thread && !Object.keys(fields).length) return print({ card: id, thread: values.thread });
      return print(await call(board, "PATCH", `/api/pages/${page}/cards/${id}`, { ...fields, from: "cli" }));
    }
    if (sub === "rm") return print(await call(board, "DELETE", `/api/pages/${page}/cards/${id}`));
    if (sub === "run") return print(await call(board, "POST", `/api/pages/${page}/cards/${id}/run`, {}));
    if (sub === "restore") return print(await call(board, "POST", "/api/trash/restore", { card: id, page: values.page }));
  }
  if (verb === "text") {
    const id = need(rest[0], "the text block id", `tabula text ${sub ?? "add"} <id> --text <markdown>`);
    const page = await pageOf(board, values);
    const fields: Record<string, unknown> = cardFields({ ...values, text: undefined, script: undefined, file: undefined });
    if (values.file !== undefined) {
      if (!existsSync(values.file)) throw new Refused(`no file ${values.file}`, "--file <path to an existing Markdown file>");
      fields.source = resolve(values.file);
      fields.text = "";
    } else fields.text = need(values.text, "--text or --file", `tabula text ${sub} ${id} --text "<markdown>" | --file notes.md`);
    if (sub === "add") return print(await call(board, "POST", `/api/pages/${page}/cards`, { id, h: 40, ...fields }));
    if (sub === "set") return print(await call(board, "PATCH", `/api/pages/${page}/cards/${id}`, { ...fields, from: "cli" }));
  }
  if (verb === "code") {
    const id = need(rest[0], "the code block id", `tabula code ${sub ?? "add"} <id> --file <path> | --text <code> [--lang L]`);
    const page = await pageOf(board, values);
    const fields: Record<string, unknown> = cardFields({ ...values, text: undefined, script: undefined, file: undefined });
    if (values.file !== undefined) {
      if (!existsSync(values.file)) throw new Refused(`no file ${values.file}`, "--file <path to an existing file>");
      fields.source = resolve(values.file);
      fields.text = "";
      fields.code = values.lang ?? languageOf(values.file);
    } else if (values.text !== undefined) {
      fields.text = values.text;
      fields.code = values.lang ?? "plaintext";
    } else if (sub === "add") throw new Refused("a code block shows --file <path> or --text <code>", `tabula code add ${id} --file script.py`);
    else if (values.lang !== undefined) fields.code = values.lang;
    if (sub === "add") return print(await call(board, "POST", `/api/pages/${page}/cards`, { id, h: 40, ...fields }));
    if (sub === "set") return print(await call(board, "PATCH", `/api/pages/${page}/cards/${id}`, { ...fields, from: "cli" }));
    throw new Refused(`code takes add or set, not ${sub}`, `tabula code add ${id} --file script.py`);
  }
  if (verb === "embed" || verb === "button" || verb === "section" || verb === "paper") {
    const id = need(rest[0], `the ${verb} id`, `tabula ${verb} ${sub ?? "add"} <id> ...`);
    const page = await pageOf(board, values);
    const fields = cardFields({ ...values, text: undefined, script: undefined });
    if (sub === "set") return print(await call(board, "PATCH", `/api/pages/${page}/cards/${id}`, { ...fields, from: "cli" }));
    if (sub !== "add") throw new Refused(`${verb} takes add or set`, `tabula ${verb} add ${id} ...`);
    if (verb === "embed") {
      const embed = need(fields.embed as string | undefined, "--url or --file", `tabula embed add ${id} --url <address> | --file <path> [--w 640]`);
      const w = (fields.w as number | undefined) ?? 640;
      const youtube = /youtu\.?be/.test(embed);
      const pdf = /\.pdf$/i.test(embed);
      const h = youtube ? Math.round((w * 9) / 16) + 28 : pdf ? Math.round(w * 1.3) + 28 : 240;
      return print(await call(board, "POST", `/api/pages/${page}/cards`, { id, w, h, ...(pdf ? { fixed: true } : {}), ...fields }));
    }
    if (verb === "button") {
      need(fields.button, "--label", `tabula button add ${id} --label <words> --link <target>`);
      need(fields.link, "--link", `tabula button add ${id} --label <words> --link <target>`);
      return print(await call(board, "POST", `/api/pages/${page}/cards`, { id, w: 180, h: 44, fixed: true, ...fields }));
    }
    if (verb === "section") {
      need(fields.title, "--title", `tabula section add ${id} --title <title> --x X --y Y --w W --h H`);
      for (const key of ["x", "y", "w", "h"]) need(fields[key], `--${key}`, `tabula section add ${id} --title <title> --x X --y Y --w W --h H`);
      return print(await call(board, "POST", `/api/pages/${page}/cards`, { id, section: true, fixed: true, ...fields }));
    }
    need(fields.cite, "--cite", `tabula paper add ${id} --cite <DOI | arXiv:... | pmid:... | isbn:... | pb:<paperbank id> | BibTeX key>`);
    return print(await call(board, "POST", `/api/pages/${page}/cards`, { id, w: 420, h: 120, ...fields }));
  }
  if (verb === "stack") {
    const name = need(rest[0], "the stack name", "tabula stack set <name> <card,card,...> [--gap G]");
    const page = await pageOf(board, values);
    if (sub === "set") return print(await call(board, "POST", `/api/pages/${page}/stacks/${name}`, { cards: listOf(rest[1]) ?? [], ...(values.gap ? { gap: numberOf(values.gap, "gap") } : {}) }));
    if (sub === "rm") return print(await call(board, "DELETE", `/api/pages/${page}/stacks/${name}`));
  }
  if (verb === "arrange") {
    const page = await pageOf(board, values);
    return print(await call(board, "POST", `/api/pages/${page}/arrange`, { cards: listOf(rest[0] ?? sub) ?? [], columns: numberOf(values.columns, "columns") ?? 3, ...(values.gap ? { gap: numberOf(values.gap, "gap") } : {}) }));
  }
  if (verb === "arrow") {
    const page = await pageOf(board, values);
    if (sub === "add") return print(await call(board, "POST", `/api/pages/${page}/arrows`, { from: need(rest[0], "the from card", "tabula arrow add <from> <to> [--title label]"), to: need(rest[1], "the to card", "tabula arrow add <from> <to>"), ...(values.title ? { label: values.title } : {}) }));
    if (sub === "rm") return print(await call(board, "DELETE", `/api/pages/${page}/arrows/${need(rest[0], "the arrow id", "tabula outline  # lists the arrows")}`));
  }
  if (verb === "group") {
    const name = need(rest[0], "the group id", `tabula group ${sub ?? "add"} <id> ...`);
    const page = await pageOf(board, values);
    if (sub === "add") return print(await call(board, "POST", `/api/pages/${page}/groups`, { id: name, cards: need(listOf(rest[1]), "the cards", `tabula group add ${name} <card,card,...>`), ...(values.title ? { title: values.title } : {}), ...(values.thread ? { thread: values.thread, ...(values.after ? { after: values.after } : {}) } : {}) }));
    if (sub === "rm") return print(await call(board, "DELETE", `/api/pages/${page}/groups/${name}`));
    if (sub === "move" && values.thread) return print(await call(board, "POST", `/api/pages/${page}/groups/${name}/move`, { thread: values.thread, ...(values.after ? { after: values.after } : {}) }));
    if (sub === "move") {
      const x = need(numberOf(values.x, "x"), "--x", `tabula group move ${name} --x X --y Y`);
      const y = need(numberOf(values.y, "y"), "--y", `tabula group move ${name} --x X --y Y`);
      return print(await call(board, "POST", `/api/pages/${page}/groups/${name}/move`, { x, y }));
    }
    throw new Refused(`group takes add, rm or move, not ${sub}`, "tabula group add <id> <a,b,c>");
  }
  if (verb === "thread") {
    const id = need(rest[0], "the thread id", `tabula thread ${sub ?? "add"} <id> ...`);
    const page = await pageOf(board, values);
    if (sub === "add") return print(await call(board, "POST", `/api/pages/${page}/threads`, { id, title: values.title ?? id, ...(values.first ? { after: null } : values.after ? { after: values.after } : {}) }));
    if (sub === "set") return print(await call(board, "PATCH", `/api/pages/${page}/threads/${id}`, { title: need(values.title, "--title", `tabula thread set ${id} --title "<title>"`) }));
    if (sub === "rm") return print(await call(board, "DELETE", `/api/pages/${page}/threads/${id}`));
    if (sub === "move") {
      if (!values.first && !values.after) throw new Refused("say where: --after <thread> or --first", `tabula thread move ${id} --after <thread>`);
      return print(await call(board, "POST", `/api/pages/${page}/threads/${id}/move`, { after: values.first ? null : values.after }));
    }
    throw new Refused(`thread takes add, set, rm or move, not ${sub}`, 'tabula thread add <id> --title "<title>"');
  }
  if (verb === "trash") {
    if (sub === "restore") return print(await call(board, "POST", "/api/trash/restore", { kept: need(rest[0], "the trashed name", "tabula trash  # lists them") }));
    return print(await call(board, "GET", "/api/trash"));
  }
  if (verb === "outline") {
    const outline = ((await call(board, "GET", "/api/outline")) as { outline: string }).outline;
    if (!values.page) return void process.stdout.write(outline);
    const lines = outline.split("\n");
    const shown = [lines[0]!];
    let inPage = false;
    for (const line of lines.slice(1)) {
      if (!line.startsWith(" ")) inPage = line.startsWith(`page ${values.page} `);
      if (inPage) shown.push(line);
    }
    if (shown.length === 1) throw new Refused(`the board has no page ${values.page}`, "tabula outline  # lists every page");
    process.stdout.write(`${shown.join("\n")}\n`);
    return;
  }
  if (verb === "trace") {
    const cards = (await call(board, "GET", "/api/trace")) as { page: string; card: string; script: string; script_sha256?: string; inputs?: { path: string; sha256: string | null }[]; ran_at?: string; changed: string[] }[];
    if (values.json) return print(cards);
    for (const card of cards) {
      process.stdout.write(`${card.page}/${card.card}  ${card.script}  ${card.script_sha256?.slice(0, 12) ?? "not run"}${card.ran_at ? `  ran ${card.ran_at}` : ""}\n`);
      for (const input of card.inputs ?? []) process.stdout.write(`    ${input.sha256?.slice(0, 12) ?? "missing"}  ${input.path}${card.changed.includes(input.path) ? "  CHANGED" : ""}\n`);
    }
    return;
  }
  if (verb === "check") {
    const problems = (await call(board, "GET", "/api/check")) as { kind: string; page: string; card: string; message: string; fix: string }[];
    if (values.json) return print(problems);
    const defects = problems.filter((p) => p.kind !== "user-overlap");
    const userPlaced = problems.filter((p) => p.kind === "user-overlap");
    if (!defects.length) process.stdout.write("no problems\n");
    for (const problem of defects) process.stdout.write(`${problem.kind.padEnd(15)} ${problem.page}${problem.card ? `/${problem.card}` : ""}: ${problem.message}\n                fix: ${problem.fix}\n`);
    if (userPlaced.length) process.stdout.write(`placed by the user, not defects; leave them:\n${userPlaced.map((p) => `  ${p.page}/${p.card}: ${p.message}\n`).join("")}`);
    process.exitCode = defects.length ? 1 : 0;
    return;
  }
  if (verb === "space") {
    const page = await pageOf(board, values);
    const usage = "tabula space --at <card> | --at col:N | --at row:N  --right N | --down N [--page P]";
    const at = need(values.at, "--at", usage);
    const right = numberOf(values.right, "right");
    const down = numberOf(values.down, "down");
    return print(await call(board, "POST", `/api/pages/${page}/space`, { at, ...(right !== undefined ? { right } : {}), ...(down !== undefined ? { down } : {}) }));
  }
  if (verb === "migrate-grid") return print(await call(board, "POST", "/api/migrate-grid", {}));
  if (verb === "settle") return print(await call(board, "POST", "/api/settle", values.page ? { page: values.page } : {}));
  if (verb === "shot") {
    const page = await pageOf(board, values);
    return print(await call(board, "POST", "/api/shot", { page, ...(values.card ? { card: values.card } : {}) }));
  }
  if (verb === "refs") {
    const answer = (await call(board, "POST", "/api/refs", { format: values.format === "ris" ? "ris" : "bibtex" })) as { text: string };
    process.stdout.write(answer.text.endsWith("\n") ? answer.text : `${answer.text}\n`);
    return;
  }
  if (verb === "search") return print(await workspaceCall(servedRoot(board), "POST", "/api/search", { query: need(sub, "the words", 'tabula search "<words>"') }));
  if (verb === "apply") {
    const file = need(sub, "the plan file", "tabula apply plan.json [--prune]");
    const plan = JSON.parse(readFileSync(file, "utf8")) as { pages?: { cards?: Record<string, unknown>[] }[]; prune?: boolean };
    const here = dirname(resolve(file));
    for (const page of plan.pages ?? [])
      for (const card of page.cards ?? []) {
        for (const key of ["script", "html", "file", "source"]) {
          if (typeof card[key] !== "string" || /^https?:\/\//.test(card[key] as string)) continue;
          const path = resolve(here, card[key] as string);
          if (!existsSync(path)) throw new Refused(`card ${String(card.id)}: no file ${path}`, "paths in a plan are relative to the plan file");
          if (key === "script") card.script = readFileSync(path, "utf8");
          else if (key === "source") card.source = path;
          else {
            card.embed = path;
            delete card[key];
          }
        }
        if (typeof card.url === "string") {
          card.embed = card.url;
          delete card.url;
        }
        if (card.source !== undefined && card.text === undefined) card.text = "";
      }
    return print(await call(board, "POST", "/api/apply", { ...plan, prune: values.prune ?? plan.prune ?? false }));
  }
  if (verb === "control" && sub === "add") {
    const id = need(rest[0], "the control id", "tabula control add <id> --var <name> ...");
    const page = await pageOf(board, values);
    const fields = { ...cardFields({ ...values, text: undefined, script: undefined }), control: need(values.var, "--var", `tabula control add ${id} --var <name> ...`) };
    for (const key of ["x", "y", "w", "h"]) need(fields[key as keyof typeof fields], `--${key}`, `tabula control add ${id} --var <name> --x 0 --y 0 --w 420 --h 64`);
    return print(await call(board, "POST", `/api/pages/${page}/cards`, { id, ...fields }));
  }
  if (verb === "comments") return print(await call(board, "GET", values.open ? "/api/queue" : "/api/comments"));
  if (verb === "comment") {
    const author = values.as ?? "agent";
    if (sub === "add") {
      let numbers: (number | undefined)[] | null = null;
      if (values.region !== undefined) {
        numbers = [];
        for (const part of listOf(values.region)!) numbers.push(numberOf(part, "region"));
      }
      return print(await call(board, "POST", "/api/comments", { page: await pageOf(board, values), region: numbers, text: need(values.text, "--text", '--text "<message>"'), author }));
    }
    const id = need(rest[0], "the comment id", "tabula comments  # lists ids");
    if (sub === "reply") return print(await call(board, "POST", `/api/comments/${id}/messages`, { text: need(values.text, "--text", '--text "<message>"'), author }));
  }
  throw new Refused(`unknown command: tabula ${positionals.join(" ")}`, "tabula --help");
}

main(process.argv.slice(2)).catch((error: unknown) => {
  if (error instanceof Refused) {
    process.stderr.write(`tabula: ${error.message}\nFix: ${error.fix}\n`);
    process.exit(2);
  }
  if (error instanceof TypeError && (error as { code?: string }).code?.startsWith("ERR_PARSE_ARGS")) {
    process.stderr.write(`tabula: ${error.message}\nFix: tabula --help\n`);
    process.exit(2);
  }
  throw error;
});
