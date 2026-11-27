/**
 * Comments on disk, one folder each under `.tabula/comments/<id>/`: `comment.json` and the region screenshots taken
 * as messages arrive. Screenshots need Playwright; without it a comment is kept without them and the reason is said once.
 * A message is saved and answered at once; its screenshot is taken after, saved into the message and announced through
 * `shotTaken`, so sending a comment never waits for the browser.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync } from "node:fs";
import { join } from "node:path";
import { coveredCards, Refused, type Region } from "../core/board.js";
import { commentId, statusAfter, USER, type BoardComment, type CommentMessage, type CommentStatus } from "../core/comments.js";
import type { BoardStore } from "./store.js";
import { writeAtomic } from "./store.js";

type Browser = import("playwright").Browser;

export class CommentStore {
  private comments = new Map<string, BoardComment>();
  private browser: Promise<Browser | null> | null = null;
  /** The comment each client nonce made, so a send repeated by a double Enter or a retry makes one comment. */
  private sent = new Map<string, Promise<BoardComment>>();

  constructor(
    private readonly store: BoardStore,
    private readonly base: () => string,
    private readonly shotTaken: (comment: BoardComment, message: CommentMessage) => void,
  ) {
    const dir = this.dir();
    if (!existsSync(dir)) return;
    for (const name of readdirSync(dir).sort()) {
      const path = join(dir, name, "comment.json");
      if (existsSync(path)) this.comments.set(name, JSON.parse(readFileSync(path, "utf8")) as BoardComment);
    }
  }

  dir(id?: string): string {
    const root = join(this.store.root, ".tabula", "comments");
    return id ? join(root, id) : root;
  }

  list(): BoardComment[] {
    return [...this.comments.values()];
  }

  get(id: string): BoardComment {
    const comment = this.comments.get(id);
    if (!comment) throw new Refused(`no comment ${id}`, "tabula comments  # every comment with its id");
    return comment;
  }

  private save(comment: BoardComment): void {
    mkdirSync(this.dir(comment.id), { recursive: true });
    writeAtomic(join(this.dir(comment.id), "comment.json"), `${JSON.stringify(comment, null, 2)}\n`);
    this.comments.set(comment.id, comment);
  }

  add(page: string, region: Region | null, text: string, author = USER, nonce?: string, cards?: string[]): Promise<BoardComment> {
    if (!nonce) return this.create(page, region, text, author, cards);
    const earlier = this.sent.get(nonce);
    if (earlier) return earlier;
    const made = this.create(page, region, text, author, cards);
    this.sent.set(nonce, made);
    made.catch(() => this.sent.delete(nonce));
    return made;
  }

  /** `cards`, when given, names the cards the comment is about (a click on one card); otherwise they are the cards the region overlaps, or none for a comment on the whole page. */
  private async create(page: string, region: Region | null, text: string, author: string, cards?: string[]): Promise<BoardComment> {
    this.store.page(page);
    if (!text.trim()) throw new Refused("a comment needs a message", 'tabula comment add --page <page> --region x,y,w,h --text "<message>"');
    if (region !== null && (!Array.isArray(region) || region.length !== 4 || region.some((v) => !Number.isFinite(v)) || region[2] <= 0 || region[3] <= 0))
      throw new Refused(`a region is x,y,w,h with positive w and h; got ${JSON.stringify(region)}`, "--region 0,0,400,300, or no --region for the whole page");
    for (const card of cards ?? []) this.store.card(page, card);
    const now = new Date().toISOString();
    const comment: BoardComment = {
      id: commentId(new Date(), Math.random()),
      page,
      region,
      cards: cards ?? (region ? coveredCards(region, this.store.cardsOf(page)) : []),
      thread: [{ author, at: now, text }],
      status: statusAfter(author),
      createdAt: now,
      updatedAt: now,
    };
    this.save(comment);
    this.shootLater(comment, comment.thread[0]!, "shot-0.png");
    return comment;
  }

  async reply(id: string, text: string, author: string): Promise<BoardComment> {
    const comment = this.get(id);
    if (!text.trim()) throw new Refused("a reply needs a message", `tabula comment reply ${id} --text "<message>"`);
    if ((comment.status === "resolved" || comment.status === "held") && author !== USER)
      throw new Refused(`comment ${id} is ${comment.status}; agents leave it until the user moves it back to the queue`, "tabula comments --open");
    const shotName = `shot-${comment.thread.length}.png`;
    const message: CommentMessage = { author, at: new Date().toISOString(), text };
    comment.thread.push(message);
    comment.status = statusAfter(author);
    comment.updatedAt = new Date().toISOString();
    this.save(comment);
    if (author === USER) this.shootLater(comment, message, shotName);
    return comment;
  }

  resolve(id: string, author: string): BoardComment {
    if (author !== USER) throw new Refused("only the user resolves a comment; an agent's reply marks it answered", `tabula comment reply ${id} --text "<what was done>"`);
    const comment = this.get(id);
    comment.status = "resolved";
    comment.updatedAt = new Date().toISOString();
    this.save(comment);
    return comment;
  }

  /** A move on the board: the user parks, releases, resolves or reopens a comment, or sets its place in the Queue. */
  move(id: string, author: string, status?: CommentStatus, rank?: number): BoardComment {
    if (author !== USER) throw new Refused("only the user moves comments on the board", `tabula comment reply ${id} --text "<answer>"`);
    const comment = this.get(id);
    if (status !== undefined) {
      if (!["open", "answered", "held", "resolved"].includes(status)) throw new Refused(`no status ${status}`, "status is open, answered, held or resolved");
      comment.status = status;
    }
    if (rank !== undefined) {
      if (!Number.isFinite(rank)) throw new Refused("rank must be a number", "rank: the midpoint of the new neighbours' ranks");
      comment.rank = rank;
    }
    comment.updatedAt = new Date().toISOString();
    this.save(comment);
    return comment;
  }

  private async launch(): Promise<Browser | null> {
    try {
      const { chromium } = await import("playwright");
      return await chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
    } catch (error) {
      process.stderr.write(`comment screenshots need Playwright and its Chromium (bunx playwright install chromium): ${(error as Error).message.split("\n")[0]}\n`);
      return null;
    }
  }

  /** Take a message's screenshot after it has been saved and answered, then save it into the message and announce it. */
  private shootLater(comment: BoardComment, message: CommentMessage, name: string): void {
    void this.shoot(comment, name).then((shot) => {
      if (shot) message.shot = shot;
      this.save(comment);
      this.shotTaken(comment, message);
    });
  }

  /** The region as the board shows it now, rendered by the board's own page in shot mode. */
  private async shoot(comment: BoardComment, name: string): Promise<string | null> {
    return (await this.shot(comment.page, comment.region, join(this.dir(comment.id), name))) ? name : null;
  }

  /** A screenshot of a region of a page (the whole page when none is given) into `file`; false when none could be taken. */
  async shot(pageId: string, region: Region | null, file: string): Promise<boolean> {
    this.browser ??= this.launch();
    const browser = await this.browser;
    if (!browser) return false;
    const box = region ?? this.pageBounds(pageId);
    if (!box) return false;
    const [x, y, w, h] = box;
    const scale = Math.min(2, 1600 / w, 1200 / h);
    const page = await browser.newPage({ viewport: { width: Math.ceil(w * scale), height: Math.ceil(h * scale) } });
    try {
      await page.goto(`${this.base()}/?shot=${encodeURIComponent(pageId)}&region=${x},${y},${w},${h}`, { waitUntil: "load" });
      await page.waitForFunction(() => (window as unknown as { __TABULA_READY__?: boolean }).__TABULA_READY__ === true, null, { timeout: 30_000 });
      await page.screenshot({ path: file });
      return true;
    } catch (error) {
      process.stderr.write(`no screenshot of ${pageId}: ${(error as Error).message.split("\n")[0]}\n`);
      return false;
    } finally {
      await page.close();
    }
  }

  /** A PNG of one HTML frame loaded alone at `width` x `height`, with the bound variables posted in as the board does; false when none could be taken. */
  async frameShot(url: string, width: number, height: number, file: string, values: Record<string, number | string>): Promise<boolean> {
    this.browser ??= this.launch();
    const browser = await this.browser;
    if (!browser) return false;
    const page = await browser.newPage({ viewport: { width, height } });
    const temporary = `${file}.${process.pid}.tmp.png`;
    try {
      await page.goto(url, { waitUntil: "load" });
      if (Object.keys(values).length) await page.evaluate((held) => window.postMessage({ board: "variables", values: held }, "*"), values);
      await page.waitForTimeout(1500);
      await page.screenshot({ path: temporary });
      renameSync(temporary, file);
      return true;
    } catch (error) {
      process.stderr.write(`no poster of ${url}: ${(error as Error).message.split("\n")[0]}\n`);
      return false;
    } finally {
      await page.close();
    }
  }

  /** Load a page headless with measuring on, so every card takes the height of its content, and wait until no height changes; false when no browser started. */
  async settle(pageId: string): Promise<boolean> {
    this.browser ??= this.launch();
    const browser = await this.browser;
    if (!browser) return false;
    const box = this.pageBounds(pageId);
    if (!box) return true;
    const [x, y, w, h] = box;
    const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
    const heights = () => this.store.cardsOf(pageId).map((card) => `${card.id}:${card.y}:${card.h}`).join(",");
    try {
      await page.goto(`${this.base()}/?shot=${encodeURIComponent(pageId)}&region=${x},${y},${w},${h}&settle=1`, { waitUntil: "load" });
      await page.waitForFunction(() => (window as unknown as { __TABULA_READY__?: boolean }).__TABULA_READY__ === true, null, { timeout: 30_000 });
      let last = heights();
      for (let quiet = 0, i = 0; quiet < 3 && i < 40; i++) {
        await page.waitForTimeout(500);
        const now = heights();
        quiet = now === last ? quiet + 1 : 0;
        last = now;
      }
      return true;
    } catch (error) {
      process.stderr.write(`could not settle ${pageId}: ${(error as Error).message.split("\n")[0]}\n`);
      return false;
    } finally {
      await page.close();
    }
  }

  /** Every card of a page with a margin around them: what a comment on the whole page shows. */
  private pageBounds(page: string): Region | null {
    const cards = this.store.cardsOf(page);
    if (!cards.length) return null;
    let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
    for (const card of cards) {
      left = Math.min(left, card.x);
      top = Math.min(top, card.y);
      right = Math.max(right, card.x + card.w);
      bottom = Math.max(bottom, card.y + card.h);
    }
    return [left - 24, top - 24, right - left + 48, bottom - top + 48];
  }

  async close(): Promise<void> {
    const browser = await this.browser;
    await browser?.close();
  }
}
