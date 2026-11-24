/** Changes that come from the server (or from a preview) go into tldraw as remote ones, so the sync handlers neither send them back nor block them, and they work on the read-only address too. */
import type { Editor } from "tldraw";

export function unlocked(editor: Editor, change: () => void): void {
  if (!editor.getInstanceState().isReadonly) return change();
  editor.updateInstanceState({ isReadonly: false });
  try {
    change();
  } finally {
    editor.updateInstanceState({ isReadonly: true });
  }
}

/** A change that came from the server: marked remote, so the sync handlers neither send it back nor block it. */
export function asServer(editor: Editor, change: () => void): void {
  unlocked(editor, () => editor.store.mergeRemoteChanges(() => editor.run(change, { history: "ignore", ignoreShapeLock: true })));
}
