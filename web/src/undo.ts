/**
 * Undo and redo of what the user did in this tab: moves, resizes, deletions (a deleted card comes back from the
 * board's trash) and text edits. Cmd/Ctrl+Z undoes, Cmd/Ctrl+Shift+Z or Ctrl+Y redoes.
 */
export interface Step {
  undo: () => void;
  redo: () => void;
}

const done: Step[] = [];
const undone: Step[] = [];

export function pushUndo(step: Step): void {
  done.push(step);
  if (done.length > 200) done.shift();
  undone.length = 0;
}

export function undo(): boolean {
  const step = done.pop();
  if (!step) return false;
  step.undo();
  undone.push(step);
  return true;
}

export function redo(): boolean {
  const step = undone.pop();
  if (!step) return false;
  step.redo();
  done.push(step);
  return true;
}
