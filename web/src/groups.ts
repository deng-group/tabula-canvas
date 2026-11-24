/**
 * Grouping, as in a slide editor. Ctrl/Cmd+G (or the Group button) groups the selected cards, Ctrl/Cmd+Shift+G (or
 * Ungroup) takes the group apart. A click on any member selects the whole group, a drag moves every member, a
 * double-click on a member enters the group and selects that member alone; Escape or a click outside leaves it. The
 * groups live in the page's file on the server; this file only reads them and asks the server to change them.
 */
import type { Editor, TLShapeId } from "tldraw";
import { CARD, type CardShape } from "./CardShape";
import { board, enteredGroup, groupOfCard, READ_ONLY, replaceGroups, saveGroup, shapeIdOf, type Group } from "./model";
import { pushUndo } from "./undo";

const pageOf = (editor: Editor) => editor.getCurrentPageId().slice("page:".length);

export const groupsOn = (page: string): Record<string, Group> => board.get()?.pages.find((p) => p.id === page)?.groups ?? {};

export function selectedCards(editor: Editor): CardShape[] {
  const cards: CardShape[] = [];
  for (const shape of editor.getSelectedShapes()) if (shape.type === CARD) cards.push(shape as CardShape);
  return cards;
}

/** The groups the selected cards are in. */
export function selectedGroups(editor: Editor): string[] {
  const names: string[] = [];
  for (const card of selectedCards(editor)) {
    const name = groupOfCard(card.props.page, card.props.card);
    if (name && !names.includes(name)) names.push(name);
  }
  return names;
}

/** Whether the selection is exactly one group, so grouping it again would change nothing. */
export function selectionIsOneGroup(editor: Editor): boolean {
  const names = selectedGroups(editor);
  if (names.length !== 1) return false;
  return groupsOn(pageOf(editor))[names[0]!]!.cards.length === selectedCards(editor).length;
}

export function groupSelected(editor: Editor): void {
  const cards = selectedCards(editor);
  if (READ_ONLY || cards.length < 2 || selectionIsOneGroup(editor)) return;
  const page = pageOf(editor);
  const before = groupsOn(page);
  const ids: string[] = [];
  for (const card of cards) ids.push(card.props.card);
  enteredGroup.set(null);
  let after = before;
  pushUndo({ undo: () => void replaceGroups(page, before), redo: () => void replaceGroups(page, after) });
  void saveGroup(page, `group-${Date.now().toString(36)}`, ids).then(({ groups }) => (after = groups));
}

export function ungroupSelected(editor: Editor): void {
  const names = selectedGroups(editor);
  if (READ_ONLY || !names.length) return;
  const page = pageOf(editor);
  const before = groupsOn(page);
  const after = { ...before };
  for (const name of names) delete after[name];
  enteredGroup.set(null);
  pushUndo({ undo: () => void replaceGroups(page, before), redo: () => void replaceGroups(page, after) });
  void replaceGroups(page, after);
}

/** A double-click on a card of a closed group enters the group and selects that card alone; true when it did. */
export function enterGroup(editor: Editor, shape: CardShape): boolean {
  const { page, card } = shape.props;
  const name = groupOfCard(page, card);
  const entered = enteredGroup.get();
  if (!name || (entered?.page === page && entered.id === name)) return false;
  enteredGroup.set({ page, id: name });
  editor.select(shape.id);
  return true;
}

/** Leave the entered group, leaving the whole group selected; true when there was one to leave. */
export function leaveGroup(editor: Editor): boolean {
  const entered = enteredGroup.get();
  if (!entered) return false;
  enteredGroup.set(null);
  const ids: TLShapeId[] = [];
  for (const card of groupsOn(entered.page)[entered.id]?.cards ?? []) ids.push(shapeIdOf(entered.page, card));
  editor.select(...ids);
  return true;
}

/**
 * A selection that holds some members of a group holds all of them, except in the group the user has entered. A
 * member taken out of a wholly selected group (shift-click) takes the rest out too.
 */
export function keepGroupsSelected(editor: Editor): () => void {
  let applying = false;
  return editor.sideEffects.registerAfterChangeHandler("instance_page_state", (before, after) => {
    if (applying || before.selectedShapeIds === after.selectedShapeIds) return;
    const page = after.pageId.slice("page:".length);
    const entered = enteredGroup.get();
    const selected = new Set<string>(after.selectedShapeIds);
    const wasSelected = new Set<string>(before.selectedShapeIds);
    const next = new Set(selected);
    let inEntered = false;
    for (const [name, group] of Object.entries(groupsOn(page))) {
      const ids: string[] = [];
      for (const card of group.cards) ids.push(shapeIdOf(page, card));
      const picked = ids.filter((id) => selected.has(id));
      if (entered?.page === page && entered.id === name) {
        inEntered = picked.length > 0;
        continue;
      }
      if (!picked.length || picked.length === ids.length) continue;
      const wasWhole = ids.every((id) => wasSelected.has(id));
      for (const id of ids) {
        if (wasWhole) next.delete(id);
        else next.add(id);
      }
    }
    if (entered?.page === page && !inEntered) enteredGroup.set(null);
    if (next.size === selected.size && [...next].every((id) => selected.has(id))) return;
    applying = true;
    try {
      editor.setSelectedShapes([...next] as TLShapeId[]);
    } finally {
      applying = false;
    }
  });
}
