/**
 * Region comments, after folio's (`folio/packages/core/src/comments.ts`): a region on a page, the cards it covers,
 * a thread, and whose turn it is. Only the user resolves; an agent's reply marks the comment answered.
 */
import type { Region } from "./board.js";

export const USER = "user";

/** open: the agent's turn (the Queue); answered: the user's turn; held: parked by the user, agents leave it; resolved: done. */
export type CommentStatus = "open" | "answered" | "held" | "resolved";

export interface CommentMessage {
  author: string;
  at: string;
  text: string;
  /** The region's screenshot when this message was written, a file in the comment's folder. */
  shot?: string;
}

export interface BoardComment {
  id: string;
  page: string;
  /** The box the comment was drawn on, in page coordinates; null for a comment on the whole page. */
  region: Region | null;
  cards: string[];
  thread: CommentMessage[];
  status: CommentStatus;
  /** Queue order, lower first; set by dragging on the board. Missing means the creation time in ms. */
  rank?: number;
  createdAt: string;
  updatedAt: string;
}

/** The status a comment takes after a message from `author`: the user's message reopens it, anyone else's answers it. */
export function statusAfter(author: string): CommentStatus {
  return author === USER ? "open" : "answered";
}

export const rankOf = (comment: BoardComment) => comment.rank ?? Date.parse(comment.createdAt);

/** Comments in the order agents work them: the Queue by rank, top first. */
export function queueOrder(comments: BoardComment[]): BoardComment[] {
  const open: BoardComment[] = [];
  for (const comment of comments) if (comment.status === "open") open.push(comment);
  return open.sort((a, b) => rankOf(a) - rankOf(b));
}

/** A new comment id, sortable by creation time. */
export function commentId(now: Date, random: number): string {
  const stamp = now.toISOString().replace(/[-:T.Z]/g, "").slice(0, 14);
  return `c${stamp}-${Math.floor(random * 0xffff).toString(16).padStart(4, "0")}`;
}
