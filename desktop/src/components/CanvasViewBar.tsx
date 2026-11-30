import { useState } from "react";
import { IconEye, IconEyeOff, IconFit, IconSun, IconTag, IconZoomIn, IconZoomOut } from "../Icons";

interface Props {
  /** How big the frame is drawn, as a share of its real pixels. */
  zoomPercent: number;
  canZoomOut: boolean;
  canZoomIn: boolean;
  onZoomOut: () => void;
  onZoomIn: () => void;
  onFit: () => void;
  onActualPixels: () => void;
  boxesHidden: boolean;
  onToggleBoxes: () => void;
  labelsShown: boolean;
  onToggleLabels: () => void;
  brightness: number;
  contrast: number;
  onAdjust: (change: { brightness?: number; contrast?: number }) => void;
}

/**
 * How the frame is being looked at: zoom, what is drawn over it, and
 * brightness and contrast for night footage and headlight glare.
 *
 * A slim strip under the frame. It used to float over the frame's
 * corner to save the height, and hid whatever was there - on gantry
 * footage, often the plate.
 */
function CanvasViewBar({
  zoomPercent,
  canZoomOut,
  canZoomIn,
  onZoomOut,
  onZoomIn,
  onFit,
  onActualPixels,
  boxesHidden,
  onToggleBoxes,
  labelsShown,
  onToggleLabels,
  brightness,
  contrast,
  onAdjust,
}: Props) {
  const [adjusting, setAdjusting] = useState(false);
  const adjusted = brightness !== 1 || contrast !== 1;

  return (
    <div className="label-canvas__viewbar" onMouseDown={(e) => e.stopPropagation()}>
      <button
        className="btn-icon"
        aria-label="Zoom out"
        title="Zoom out (-)"
        onClick={onZoomOut}
        disabled={!canZoomOut}
      >
        <IconZoomOut />
      </button>
      <button
        className="label-canvas__zoom"
        onClick={onFit}
        title="Fit the frame to the window (F)"
        aria-label="Fit to window"
      >
        {zoomPercent}%
      </button>
      <button
        className="btn-icon"
        aria-label="Zoom in"
        title="Zoom in (+, or the mouse wheel)"
        onClick={onZoomIn}
        disabled={!canZoomIn}
      >
        <IconZoomIn />
      </button>
      <button className="btn-icon" aria-label="Fit" title="Fit (F)" onClick={onFit}>
        <IconFit />
      </button>
      <button className="label-canvas__onetoone" title="One screen pixel per frame pixel" onClick={onActualPixels}>
        1:1
      </button>
      <span className="label-canvas__viewbar-sep" />
      <button
        className="btn-icon"
        aria-label={boxesHidden ? "Show boxes" : "Hide boxes"}
        aria-pressed={boxesHidden}
        title={boxesHidden ? "Show boxes (H)" : "Hide boxes to see what is under them (H)"}
        onClick={onToggleBoxes}
      >
        {boxesHidden ? <IconEyeOff /> : <IconEye />}
      </button>
      <button
        className="btn-icon"
        aria-label={labelsShown ? "Hide class names" : "Show class names"}
        aria-pressed={!labelsShown}
        title="Class names on the boxes (L)"
        onClick={onToggleLabels}
        data-off={labelsShown ? undefined : "true"}
      >
        <IconTag />
      </button>
      <button
        className="btn-icon"
        aria-label="Brightness and contrast"
        aria-expanded={adjusting}
        title="Brightness and contrast - for night and glare"
        onClick={() => setAdjusting((open) => !open)}
        data-off={adjusted ? undefined : "true"}
      >
        <IconSun />
      </button>
      {adjusting && (
        <div className="label-canvas__adjust" role="group" aria-label="Image adjustments">
          <label>
            Brightness <span>{Math.round(brightness * 100)}%</span>
            <input
              type="range"
              min={0.4}
              max={3}
              step={0.05}
              value={brightness}
              onChange={(e) => onAdjust({ brightness: Number(e.target.value) })}
              onPointerUp={(e) => e.currentTarget.blur()}
            />
          </label>
          <label>
            Contrast <span>{Math.round(contrast * 100)}%</span>
            <input
              type="range"
              min={0.4}
              max={3}
              step={0.05}
              value={contrast}
              onChange={(e) => onAdjust({ contrast: Number(e.target.value) })}
              onPointerUp={(e) => e.currentTarget.blur()}
            />
          </label>
          <button onClick={() => onAdjust({ brightness: 1, contrast: 1 })}>Reset</button>
        </div>
      )}
      <span className="label-canvas__viewbar-hint">
        <span className="kbd">wheel</span> zoom · <span className="kbd">Space</span>+drag pan ·{" "}
        <span className="kbd">?</span> shortcuts
      </span>
    </div>
  );
}

export default CanvasViewBar;
