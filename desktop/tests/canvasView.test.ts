import { describe, expect, it } from "vitest";
import { clampView, FIT, MAX_SCALE, zoomAround } from "../src/canvasView";

describe("zoomAround", () => {
  it("keeps the point under the cursor where it was", () => {
    // A point 100px into the fitted frame, viewed at 1x.
    const next = zoomAround(FIT, 2, 100, 50);
    // After zooming, that frame point sits at shift + scale * local.
    expect(next.x + 2 * 100).toBe(100);
    expect(next.y + 2 * 50).toBe(50);
  });

  it("works from an already magnified view", () => {
    const view = { scale: 2, x: -100, y: -40 };
    // The cursor is 300px from the frame's on-screen corner: local 150.
    const next = zoomAround(view, 4, 300, 100);
    expect(next.x + 4 * 150).toBe(view.x + 2 * 150);
    expect(next.y + 4 * 50).toBe(view.y + 2 * 50);
  });

  it("never goes below fit or past the maximum", () => {
    expect(zoomAround(FIT, 0.2, 0, 0).scale).toBe(1);
    expect(zoomAround(FIT, 1000, 0, 0).scale).toBe(MAX_SCALE);
  });
});

describe("clampView", () => {
  const stage = { width: 400, height: 300 };
  const viewport = { width: 600, height: 300 };

  it("at fit there is nothing to keep", () => {
    expect(clampView({ scale: 1, x: 50, y: 50 }, stage, viewport)).toEqual(FIT);
  });

  it("stops a magnified frame leaving empty space at its edges", () => {
    // 2x: 800x600 inside 600x300. The layout puts the fitted frame 100px
    // in from the left, so the shift may run from -300 to -100.
    expect(clampView({ scale: 2, x: 0, y: 0 }, stage, viewport)).toEqual({ scale: 2, x: -100, y: 0 });
    expect(clampView({ scale: 2, x: -900, y: -900 }, stage, viewport)).toEqual({ scale: 2, x: -300, y: -300 });
  });

  it("centres an axis where the magnified frame still fits", () => {
    const wide = { width: 1200, height: 300 };
    // 1.5x: 600px wide in a 1200px viewport - centred, whatever was asked.
    expect(clampView({ scale: 1.5, x: 999, y: 0 }, stage, wide).x).toBe(-100);
  });
});
