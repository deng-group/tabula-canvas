/**
 * Opening a page in the browser of the machine an SSH session came from, through that session, taken from folio
 * (`folio/packages/cli/src/sessionopen.ts`, `folio/spec/live/session-opener.md`). The session carries two forwards set
 * in the user's ssh config: tabula's port home (`LocalForward 4321 127.0.0.1:4321`) and a return channel to
 * `folio opener` on the user's machine (`RemoteForward`). Both ends share a secret in `~/.folio/opener.json`, so
 * tabula reuses folio's opener and needs no helper of its own.
 */
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const ASK_MS = 4000;

/** What `~/.folio/opener.json` holds on this machine: the return channel's port and the shared secret. */
export interface OpenerConfig {
  port: number;
  token: string;
}

/** Whether this process arrived over SSH, and so is a forward away from the user's browser. */
export const overSsh = (env: NodeJS.ProcessEnv = process.env): boolean => !!(env.SSH_CONNECTION || env.SSH_TTY);

/**
 * The opener settings.
 *
 * @param path - the settings file, by default `~/.folio/opener.json`.
 * @returns the port and secret, or null when the file is missing, unreadable or incomplete.
 */
export function readOpener(path = join(homedir(), ".folio", "opener.json")): OpenerConfig | null {
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as Partial<OpenerConfig>;
    return typeof parsed.port === "number" && typeof parsed.token === "string" && parsed.token ? { port: parsed.port, token: parsed.token } : null;
  } catch {
    return null;
  }
}

/**
 * Ask `folio opener` on the user's machine to open `url`, through the session's return channel. The address is sent
 * as `http://localhost:N/...` with the same port, which the session's `LocalForward` carries.
 *
 * @param url - the page on this machine (`http://127.0.0.1:N/...`).
 * @param config - the return channel's port and the secret; by default read from `~/.folio/opener.json`.
 * @returns the address opened, or null when not over SSH, there is no channel, or it refused.
 */
export async function openThroughSession(url: string, config: OpenerConfig | null = readOpener()): Promise<string | null> {
  if (!config || !overSsh()) return null;
  const address = url.replace("//127.0.0.1:", "//localhost:");
  const res = await fetch(`http://127.0.0.1:${config.port}/open`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ token: config.token, url: address }),
    signal: AbortSignal.timeout(ASK_MS),
  }).catch(() => null);
  return res?.ok ? address : null;
}
