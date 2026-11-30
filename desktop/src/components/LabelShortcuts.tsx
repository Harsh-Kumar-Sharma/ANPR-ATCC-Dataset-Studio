import { IconKeyboard } from "../Icons";

interface Props {
  open: boolean;
  onToggle: (open: boolean) => void;
  /** Which of the canvas's optional moves are on, so the list only
   *  names keys that do something here. */
  canAdvance: boolean;
  canStep: boolean;
  hasNav: boolean;
}

/**
 * Every key the canvas answers to, folded away under the side panel.
 *
 * Folded because the list outgrew the panel: once zoom, undo and copy
 * arrived it pushed the boxes off the bottom. "?" opens it from
 * anywhere on the canvas. Folded is not hidden - it stays in the page,
 * so it is still there for a screen reader and a search.
 */
function LabelShortcuts({ open, onToggle, canAdvance, canStep, hasNav }: Props) {
  return (
    <details
      className="label-canvas__help"
      open={open}
      onToggle={(e) => onToggle((e.currentTarget as HTMLDetailsElement).open)}
    >
      <summary>
        <IconKeyboard /> Keyboard shortcuts <span className="kbd">?</span>
      </summary>
      <div className="label-canvas__shortcuts" data-testid="label-shortcuts">
        <span>drag to draw - inside a box too (click a box to select it, drag the selected one to move it)</span>
        <span>
          <span className="kbd">Shift</span>+drag draws even inside the selected box
        </span>
        <span>
          <span className="kbd">[</span>/<span className="kbd">]</span> box
        </span>
        <span>
          <span className="kbd">1</span>–<span className="kbd">9</span> class
        </span>
        <span>
          <span className="kbd">0</span> none
        </span>
        <span>
          <span className="kbd">Del</span> delete
        </span>
        <span>
          <span className="kbd">&larr;&uarr;&rarr;&darr;</span> nudge (<span className="kbd">Shift</span> &times;10)
        </span>
        <span>
          <span className="kbd">S</span> save
        </span>
        {canAdvance && (
          <span>
            <span className="kbd">Enter</span> save &amp; next
          </span>
        )}
        {canStep && (
          <span>
            <span className="kbd">A</span>/<span className="kbd">D</span> previous / next frame
          </span>
        )}
        <span>
          <span className="kbd">Ctrl</span>
          <span className="kbd">Z</span> undo, <span className="kbd">Ctrl</span>
          <span className="kbd">Shift</span>
          <span className="kbd">Z</span> redo
        </span>
        <span>
          <span className="kbd">Ctrl</span>
          <span className="kbd">C</span>/<span className="kbd">V</span> copy / paste boxes,{" "}
          <span className="kbd">Ctrl</span>
          <span className="kbd">D</span> duplicate
        </span>
        <span>
          wheel or <span className="kbd">+</span>/<span className="kbd">-</span> zoom, <span className="kbd">F</span>{" "}
          fit
        </span>
        <span>
          <span className="kbd">Space</span>+drag or middle-drag to pan
        </span>
        <span>
          <span className="kbd">H</span> hide boxes, <span className="kbd">L</span> class names
        </span>
        <span>
          <span className="kbd">Esc</span> deselect
        </span>
        {hasNav && (
          <span>
            <span className="kbd">Ctrl</span>
            <span className="kbd">&larr;</span>/<span className="kbd">&rarr;</span> frame
          </span>
        )}
      </div>
    </details>
  );
}

export default LabelShortcuts;
