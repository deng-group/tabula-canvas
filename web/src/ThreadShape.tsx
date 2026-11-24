/**
 * A thread's header: the title above its column, drawn where the server's layout puts it. Dragging it reorders the
 * threads (threads.ts); it takes no edits of its own, and CLI `tabula thread set` changes its title.
 */
import { BaseBoxShapeUtil, HTMLContainer, T, type RecordProps, type TLShape } from "tldraw";
import { MathText } from "./Markdown";
import { SETTLING } from "./CardShape";

export const THREAD = "thread";

declare module "tldraw" {
  export interface TLGlobalShapePropsMap {
    [THREAD]: { w: number; h: number; page: string; thread: string; title: string };
  }
}

export type ThreadShape = TLShape<typeof THREAD>;

export class ThreadShapeUtil extends BaseBoxShapeUtil<ThreadShape> {
  static override type = THREAD;
  static override props: RecordProps<ThreadShape> = { w: T.number, h: T.number, page: T.string, thread: T.string, title: T.string };

  override getDefaultProps(): ThreadShape["props"] {
    return { w: 280, h: 32, page: "", thread: "", title: "" };
  }

  override canResize() {
    return false;
  }

  override canCull() {
    return !SETTLING;
  }

  override component(shape: ThreadShape) {
    return (
      <HTMLContainer className="thread-header" style={{ width: shape.props.w, height: shape.props.h }}>
        <MathText className="thread-title" text={shape.props.title || shape.props.thread} />
      </HTMLContainer>
    );
  }

  override getIndicatorPath(shape: ThreadShape) {
    const path = new Path2D();
    path.roundRect(0, 0, shape.props.w, shape.props.h, 8);
    return path;
  }
}
