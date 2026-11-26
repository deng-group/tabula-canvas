/**
 * The blue outline marks the selection only: tldraw also outlines the shape under the pointer, which the board does not
 * want, in edit mode or read-only. Hinted shapes (an arrow's target while it is drawn) keep their outline.
 */
import { ShapeIndicatorOverlayUtil, type TLShapeIndicatorOverlay } from "tldraw";

export class SelectedOnlyIndicatorOverlayUtil extends ShapeIndicatorOverlayUtil {
  override getOverlays(): TLShapeIndicatorOverlay[] {
    const overlays = super.getOverlays();
    const selected = new Set(this.editor.getSelectedShapeIds());
    const kept: TLShapeIndicatorOverlay[] = [];
    for (const overlay of overlays) {
      const idsToDisplay = overlay.props.idsToDisplay.filter((id) => selected.has(id));
      if (idsToDisplay.length || overlay.props.hintingShapeIds.length) kept.push({ ...overlay, props: { ...overlay.props, idsToDisplay } });
    }
    return kept;
  }
}
