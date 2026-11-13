/**
 * Running card scripts. Each run is a fresh subprocess, so no state survives between runs. The script gets one JSON
 * object on stdin, `{"variables", "page", "card", "out_dir", "board_dir"}`, writes any file it shows into `out_dir`,
 * and prints its output as the last stdout line: `{"image": "<file>"}`, `{"html": "<file>"}` or
 * `{"table": {"columns", "rows"}}`. A finished output is cached under the hash of the script and the values it was
 * given, so moving a slider back to a value already seen shows the result at once.
 */
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { cardOutput, chartVariables, dependedValues, runs, type Card, type CardOutput } from "../core/board.js";
import type { BoardStore } from "./store.js";
import { writeAtomic } from "./store.js";

export const RUNS_AT_ONCE = 4;
const STDERR_KEPT = 4000;

export interface CardState {
  key: string;
  running: boolean;
  output: CardOutput | null;
  outputKey: string | null;
  error: string | null;
  seconds: number | null;
  /** Counts the finished runs, so a run that gives the same cache key still reloads the card's frame. */
  run: number;
}

interface Slot {
  state: CardState;
  wanted: string | null;
  force: boolean;
}

export class Runner {
  private slots = new Map<string, Slot>();
  private queue: string[] = [];
  private active = 0;

  constructor(
    private readonly store: BoardStore,
    private readonly python: string,
    private readonly changed: (page: string, card: string, state: CardState) => void,
  ) {}

  cacheDir(key: string): string {
    return join(this.store.root, ".tabula", "cache", key);
  }

  keyOf(card: Card): string {
    const hash = createHash("sha256");
    hash.update(`${card.page}/${card.id}\0`);
    hash.update(this.store.scriptOf(card));
    hash.update("\0");
    hash.update(JSON.stringify(dependedValues(card, this.store.page(card.page))));
    return hash.digest("hex").slice(0, 32);
  }

  state(card: Card): CardState {
    return this.slot(card).state;
  }

  private slot(card: Card): Slot {
    const name = `${card.page}/${card.id}`;
    let slot = this.slots.get(name);
    if (!slot) {
      slot = { state: { key: "", running: false, output: null, outputKey: null, error: null, seconds: null, run: 0 }, wanted: null, force: false };
      this.slots.set(name, slot);
    }
    return slot;
  }

  forget(card: Card): void {
    this.slots.delete(`${card.page}/${card.id}`);
  }

  /** Bring a card up to date: show the cached output for its current values, or queue a run. */
  refresh(card: Card, force = false): void {
    if (!runs(card)) return;
    const slot = this.slot(card);
    const key = this.keyOf(card);
    slot.state.key = key;
    const cached = force ? null : this.cached(key);
    if (cached) {
      slot.state = { ...slot.state, output: cached, outputKey: key, error: null, running: slot.state.running };
      slot.wanted = null;
      this.changed(card.page, card.id, slot.state);
      return;
    }
    slot.wanted = key;
    slot.force ||= force;
    const name = `${card.page}/${card.id}`;
    if (!slot.state.running && !this.queue.includes(name)) this.queue.push(name);
    this.pump();
  }

  private cached(key: string): CardOutput | null {
    const path = join(this.cacheDir(key), "result.json");
    if (!existsSync(path)) return null;
    try {
      return cardOutput.parse(JSON.parse(readFileSync(path, "utf8")).output);
    } catch {
      return null;
    }
  }

  private pump(): void {
    while (this.active < RUNS_AT_ONCE && this.queue.length) {
      const name = this.queue.shift()!;
      const [page, id] = name.split("/") as [string, string];
      const card = this.store.cards.get(page)?.get(id);
      const slot = this.slots.get(name);
      if (!card || !slot || slot.wanted === null) continue;
      this.active += 1;
      void this.run(card, slot).finally(() => {
        this.active -= 1;
        const latest = this.store.cards.get(page)?.get(id);
        if (latest && slot.wanted !== null) this.refresh(latest);
        this.pump();
      });
    }
  }

  private async run(card: Card, slot: Slot): Promise<void> {
    const key = this.keyOf(card);
    slot.wanted = null;
    slot.force = false;
    slot.state = { ...slot.state, key, running: true };
    this.changed(card.page, card.id, slot.state);
    const outDir = this.cacheDir(key);
    rmSync(outDir, { recursive: true, force: true });
    mkdirSync(outDir, { recursive: true });
    const request = {
      variables: dependedValues(card, this.store.page(card.page)),
      page: card.page,
      card: card.id,
      out_dir: outDir,
      board_dir: this.store.root,
    };
    const started = Date.now();
    const result = await runScript(this.python, join(this.store.cardDir(card.page, card.id), card.script), request, card.timeout * 1000);
    const seconds = (Date.now() - started) / 1000;
    let output: CardOutput | null = null;
    let error = result.error;
    if (!error) {
      try {
        output = checkOutput(JSON.parse(result.lastLine), outDir, Object.keys(this.store.page(card.page).variables));
      } catch (problem) {
        error = `the last stdout line must be {"image": file}, {"html": file}, {"table": {...}} or {"chart": {...}}: ${(problem as Error).message}`;
      }
    }
    if (output) {
      writeAtomic(join(outDir, "result.json"), `${JSON.stringify({ output, seconds, stderr: result.stderr })}\n`);
      slot.state = { key, running: false, output, outputKey: key, error: null, seconds, run: slot.state.run + 1 };
    } else {
      slot.state = { ...slot.state, key, running: false, error: `${error}\n${result.stderr}`.trim(), seconds };
    }
    this.changed(card.page, card.id, slot.state);
  }
}

function checkOutput(raw: unknown, outDir: string, variables: string[]): CardOutput {
  const output = cardOutput.parse(raw);
  if ("chart" in output) {
    const missing: string[] = [];
    for (const name of chartVariables(output.chart)) if (!variables.includes(name)) missing.push(name);
    if (missing.length) throw new Error(`the chart's lines name ${missing.join(", ")}, which the page does not declare (it has ${variables.join(", ") || "none"})`);
  }
  const file = "image" in output ? output.image : "html" in output ? output.html : null;
  if (file !== null) {
    const full = resolve(outDir, file);
    if (!full.startsWith(resolve(outDir) + sep)) throw new Error(`${file} is outside out_dir`);
    if (!existsSync(full)) throw new Error(`${file} was not written into out_dir`);
  }
  return output;
}

interface ScriptResult {
  lastLine: string;
  stderr: string;
  error: string | null;
}

function runScript(python: string, script: string, request: object, timeoutMs: number): Promise<ScriptResult> {
  return new Promise((done) => {
    const child = spawn(python, [script], { cwd: resolve(script, ".."), stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, timeoutMs);
    child.stdout.on("data", (chunk: Buffer) => (stdout += chunk.toString("utf8")));
    child.stderr.on("data", (chunk: Buffer) => (stderr = (stderr + chunk.toString("utf8")).slice(-STDERR_KEPT)));
    child.on("error", (problem) => {
      clearTimeout(timer);
      done({ lastLine: "", stderr, error: `could not start ${python}: ${problem.message}` });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      const lines = stdout.trim().split("\n");
      const lastLine = lines[lines.length - 1] ?? "";
      const error = timedOut ? `stopped after ${timeoutMs / 1000} s (the card's timeout)` : code !== 0 ? `exited with code ${code}` : null;
      done({ lastLine, stderr, error });
    });
    child.stdin.on("error", (problem: NodeJS.ErrnoException) => {
      if (problem.code !== "EPIPE") stderr += `\nstdin: ${problem.message}`;
    });
    child.stdin.end(JSON.stringify(request));
  });
}
