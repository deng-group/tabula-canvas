/**
 * Posters: a PNG of every HTML card, so the browser can show the picture instead of a live frame while the card is
 * off screen, small or not touched. A poster is rendered in headless Chromium from the card's own HTML at the size
 * the card's body has, whenever the card's output (or its file) or its size changes, and kept beside the output:
 * `.tabula/cache/<key>/poster-<w>x<h>.png` for a script card, `.tabula/posters/` for a local HTML embed.
 */
import { existsSync, mkdirSync, readdirSync, rmSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import type { Card } from "../core/board.js";
import type { CommentStore } from "./comments.js";
import type { Runner } from "./runner.js";
import type { BoardStore } from "./store.js";

const TITLE_BAR = 26;
const RENDERS_AT_ONCE = 2;
const SETTLE_MS = 500;
const isUrl = (value: string) => /^https?:\/\//.test(value);

export class Posters {
  private pending = new Map<string, Promise<string | null>>();
  private waiting: (() => void)[] = [];
  private busy = 0;

  constructor(
    private readonly store: BoardStore,
    private readonly runner: Runner,
    private readonly comments: CommentStore,
    private readonly base: () => string,
  ) {}

  /** What a card's poster shows and where it is kept; null for a card that is not a same-site HTML frame. */
  private target(card: Card): { url: string; file: string; width: number; height: number } | null {
    const paper = this.store.board.look === "paper";
    const width = Math.max(1, card.w - (paper ? 0 : 2));
    const height = Math.max(1, card.collapsed ? card.h : card.h - TITLE_BAR - (paper ? 0 : 3));
    const size = `${width}x${height}`;
    if (card.embed) {
      if (isUrl(card.embed) || !/\.html?$/i.test(card.embed) || !existsSync(card.embed)) return null;
      const version = Math.round(statSync(card.embed).mtimeMs);
      const url = `${this.base()}/embed/${card.page}/${card.id}/${encodeURIComponent(basename(card.embed))}`;
      return { url, file: join(this.store.root, ".tabula", "posters", `${card.page}-${card.id}-${version}-${size}.png`), width, height };
    }
    const state = this.runner.state(card);
    if (!state.output || !("html" in state.output) || !state.outputKey) return null;
    const url = `${this.base()}/cache/${state.outputKey}/${state.output.html}`;
    return { url, file: join(this.runner.cacheDir(state.outputKey), `poster-${size}.png`), width, height };
  }

  /** The poster's file, rendered now when it does not exist yet; null when the card has none or no browser started. */
  ensure(page: string, id: string): Promise<string | null> {
    const card = this.store.card(page, id);
    const target = this.target(card);
    if (!target) return Promise.resolve(null);
    if (existsSync(target.file)) return Promise.resolve(target.file);
    const earlier = this.pending.get(target.file);
    if (earlier) return earlier;
    const made = this.render(card, target).finally(() => this.pending.delete(target.file));
    this.pending.set(target.file, made);
    return made;
  }

  /** Render in the background after a card's output or file changed; a card that no longer exists is skipped. */
  refresh(page: string, id: string): void {
    setTimeout(() => {
      try {
        void this.ensure(page, id).catch(() => undefined);
      } catch {
        return;
      }
    }, SETTLE_MS);
  }

  private async render(card: Card, target: { url: string; file: string; width: number; height: number }): Promise<string | null> {
    await this.slot();
    try {
      mkdirSync(dirname(target.file), { recursive: true });
      const held = this.store.page(card.page).variables;
      const values: Record<string, number | string> = {};
      for (const name of card.bind) if (name in held) values[name] = held[name]!.value;
      const made = await this.comments.frameShot(target.url, target.width, target.height, target.file, values);
      if (made && card.embed) this.dropStale(target.file, `${card.page}-${card.id}-`);
      return made ? target.file : null;
    } finally {
      this.release();
    }
  }

  private dropStale(keep: string, prefix: string): void {
    const dir = dirname(keep);
    for (const name of readdirSync(dir)) if (name.startsWith(prefix) && join(dir, name) !== keep) rmSync(join(dir, name), { force: true });
  }

  private slot(): Promise<void> {
    if (this.busy < RENDERS_AT_ONCE) {
      this.busy += 1;
      return Promise.resolve();
    }
    return new Promise((resolve) => this.waiting.push(resolve));
  }

  private release(): void {
    const next = this.waiting.shift();
    if (next) next();
    else this.busy -= 1;
  }
}
