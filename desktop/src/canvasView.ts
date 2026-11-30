/**
 * Zoom and pan for the labelling canvas, as plain arithmetic.
 *
 * The frame is first fitted into the viewport; a view is how far that
 * fitted frame is magnified (`scale`, 1 = fitted) and shifted (`x`, `y`,
 * screen pixels). It is applied as a CSS transform with its origin at the
 * frame's top-left corner, so the canvas's own mouse mapping - which
 * reads the image's on-screen rectangle - keeps working unchanged at
 * every zoom.
 *
 * Zoom exists because of number plates: at gantry distance a plate is
 * about 25x10 pixels of a 1080p frame, which fitted into a window is a
 * smudge nobody can box to the pixel, let alone read.
 */

export interface View {
  scale: number;
  x: number;
  y: number;
}

export interface Size {
  width: number;
  height: number;
}

export const FIT: View = { scale: 1, x: 0, y: 0 };
export const MIN_SCALE = 1;
export const MAX_SCALE = 32;
/** One wheel notch or one keypress. */
export const ZOOM_STEP = 1.25;

function clamp(value: number, low: number, high: number): number {
  return Math.min(high, Math.max(low, value));
}

/**
 * Magnify to `scale`, keeping still the point at (`px`, `py`) - measured
 * from the frame's current on-screen top-left - so the thing under the
 * cursor stays under the cursor.
 */
export function zoomAround(view: View, scale: number, px: number, py: number): View {
  const next = clamp(scale, MIN_SCALE, MAX_SCALE);
  const localX = px / view.scale;
  const localY = py / view.scale;
  return {
    scale: next,
    x: view.x + localX * (view.scale - next),
    y: view.y + localY * (view.scale - next),
  };
}

/**
 * Keep a magnified frame where it is useful: covering the viewport with
 * no empty margin on an axis where it is larger than the viewport, and
 * centred on one where it is not. At fit there is nothing to keep -
 * the layout centres it.
 *
 * `stage` is the fitted (unmagnified) size; the layout centres it in
 * `viewport`, which is where the shift is measured from.
 */
export function clampView(view: View, stage: Size, viewport: Size): View {
  if (view.scale <= MIN_SCALE) return FIT;
  const axis = (shift: number, fitted: number, room: number) => {
    const origin = (room - fitted) / 2;
    const size = fitted * view.scale;
    if (size <= room) return (room - size) / 2 - origin;
    return clamp(shift, room - size - origin, 0 - origin);
  };
  return {
    scale: view.scale,
    x: axis(view.x, stage.width, viewport.width),
    y: axis(view.y, stage.height, viewport.height),
  };
}
