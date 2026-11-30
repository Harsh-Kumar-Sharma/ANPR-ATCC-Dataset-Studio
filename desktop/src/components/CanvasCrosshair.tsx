import { useEffect, useState } from "react";
import type { Frame } from "../types";

/**
 * Guide lines through the pointer, across the whole frame, so a box's
 * edge can be lined up with a bumper or a plate's border before the
 * drag starts.
 *
 * Its own component with its own listener: following the mouse
 * re-renders only these two lines, not every box on the frame.
 */
function CanvasCrosshair({
  stage,
  image,
  frame,
  enabled,
}: {
  stage: React.RefObject<HTMLDivElement>;
  image: React.RefObject<HTMLImageElement>;
  frame: Frame;
  enabled: boolean;
}) {
  const [point, setPoint] = useState<{ x: number; y: number } | null>(null);

  useEffect(() => {
    const element = stage.current;
    if (!element || !enabled) {
      setPoint(null);
      return;
    }
    const move = (e: MouseEvent) => {
      const rect = image.current?.getBoundingClientRect();
      if (!rect || rect.width === 0 || rect.height === 0) return;
      setPoint({
        x: ((e.clientX - rect.left) / rect.width) * frame.width,
        y: ((e.clientY - rect.top) / rect.height) * frame.height,
      });
    };
    const leave = () => setPoint(null);
    element.addEventListener("mousemove", move);
    element.addEventListener("mouseleave", leave);
    return () => {
      element.removeEventListener("mousemove", move);
      element.removeEventListener("mouseleave", leave);
    };
  }, [stage, image, frame.width, frame.height, enabled]);

  if (!point) return null;
  return (
    <svg
      className="label-canvas__crosshair"
      viewBox={`0 0 ${frame.width} ${frame.height}`}
      preserveAspectRatio="none"
      aria-hidden="true"
    >
      <line x1={0} y1={point.y} x2={frame.width} y2={point.y} />
      <line x1={point.x} y1={0} x2={point.x} y2={frame.height} />
    </svg>
  );
}
export default CanvasCrosshair;
