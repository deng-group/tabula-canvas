/**
 * Opening a page on the user's own machine through VS Code's command-line socket, taken from folio
 * (`folio/packages/server/src/editoropen.ts`, `folio/packages/cli/src/opencmd.ts`). VS Code forwards the port, then
 * opens it. A forward VS Code already holds is often stale, so every open goes to a fresh relay port and the page
 * load is waited for; without one, a second fresh port is tried, and then the ssh line is printed.
 */
import { readdirSync, statSync } from "node:fs";
import { connect } from "node:net";
import { dirname, join } from "node:path";
import { hostname } from "node:os";
import { openThroughSession } from "./sessionopen.js";

const SOCKET_ENV = "VSCODE_IPC_HOOK_CLI";
const SOCKET_NAME = /^vscode-ipc-.*\.sock$/;
const ANSWER_MS = 5000;

function openExternalRequest(url: string): Uint8Array {
  const body = new TextEncoder().encode(JSON.stringify({ type: "openExternal", uris: [url] }));
  const head = new TextEncoder().encode(
    ["POST / HTTP/1.1", "Host: localhost", "Content-Type: application/json", "Accept: application/json", "Connection: close", `Content-Length: ${body.length}`, "", ""].join("\r\n"),
  );
  const message = new Uint8Array(head.length + body.length);
  message.set(head);
  message.set(body, head.length);
  return message;
}

function sockets(): string[] {
  const inherited = process.env[SOCKET_ENV] || null;
  const runtime = process.env.XDG_RUNTIME_DIR || (process.getuid ? `/run/user/${process.getuid()}` : null);
  const folders = [...new Set([inherited && dirname(inherited), runtime].filter((f): f is string => !!f))];
  const found: { path: string; written: number }[] = [];
  for (const folder of folders) {
    let names: string[] = [];
    try {
      names = readdirSync(folder);
    } catch {
      continue;
    }
    for (const name of names) {
      if (!SOCKET_NAME.test(name)) continue;
      try {
        found.push({ path: join(folder, name), written: statSync(join(folder, name)).mtimeMs });
      } catch {
        continue;
      }
    }
  }
  found.sort((a, b) => b.written - a.written);
  const order = inherited ? [inherited] : [];
  for (const socket of found) if (!order.includes(socket.path)) order.push(socket.path);
  return order;
}

function ask(path: string, message: Uint8Array): Promise<string> {
  return new Promise((done, fail) => {
    const chunks: Buffer[] = [];
    const socket = connect({ path });
    socket.setTimeout(ANSWER_MS, () => socket.destroy(new Error("no answer in time")));
    socket.on("connect", () => socket.write(message));
    socket.on("data", (chunk: Buffer) => chunks.push(chunk));
    socket.on("error", fail);
    socket.on("close", () => done(Buffer.concat(chunks).toString("latin1")));
  });
}

async function openInEditor(url: string): Promise<boolean> {
  const message = openExternalRequest(url);
  for (const path of sockets()) {
    const answer = await ask(path, message).catch(() => null);
    if (answer === null) continue;
    return /^HTTP\/1\.[01] 200 OK$/.test(answer.split("\r\n", 1)[0] ?? "");
  }
  return false;
}

async function post<T>(base: string, path: string, body: unknown): Promise<T | null> {
  const res = await fetch(`${base}${path}`, { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json" }, signal: AbortSignal.timeout(25_000) }).catch(() => null);
  return res?.ok ? ((await res.json()) as T) : null;
}

/**
 * Ask `folio opener` on the user's machine to open the page on the server's own port, through the SSH session
 * (`sessionopen.ts`); for a plain ssh terminal, where no VS Code answers.
 *
 * @returns whether the opener accepted the request.
 */
async function openHome(base: string, path: string): Promise<boolean> {
  const home = await openThroughSession(`${base}/${path}`);
  if (home) process.stdout.write(`opened ${home} in your own browser through your ssh session\n`);
  return home !== null;
}

/** Open the board on the user's machine: VS Code first, then the ssh session's opener; true once either opened it. */
export async function openOnDevice(base: string, path = ""): Promise<boolean> {
  for (const [attempt, wait] of [[1, 6000], [2, 4000]] as const) {
    const relay = await post<{ port: number }>(base, "/api/open-port", {});
    if (!relay?.port) break;
    const url = `http://127.0.0.1:${relay.port}/${path}`;
    if (!(await openInEditor(url))) {
      if (await openHome(base, path)) return true;
      process.stdout.write(`no VS Code window answered; open ${base}/ in a browser, or forward it: ssh -L ${new URL(base).port}:127.0.0.1:${new URL(base).port} ${hostname()}\n`);
      return false;
    }
    process.stdout.write(`asked VS Code to open ${url} (attempt ${attempt}); waiting for the page to load\n`);
    const loaded = await post<{ loaded: boolean }>(base, "/api/open-port/wait", { port: relay.port, ms: wait });
    if (loaded?.loaded) {
      process.stdout.write("the board loaded in your browser\n");
      return true;
    }
  }
  if (await openHome(base, path)) return true;
  const port = new URL(base).port;
  process.stdout.write(`VS Code said it opened the board and no browser loaded it. Forward it yourself:\n  ssh -L ${port}:127.0.0.1:${port} ${hostname()}\n  then open http://localhost:${port}/\n`);
  return false;
}
