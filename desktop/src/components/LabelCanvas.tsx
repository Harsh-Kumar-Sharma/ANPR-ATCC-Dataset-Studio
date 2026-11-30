import { useEffect, useRef, useState } from "react";
import { api, ApiError } from "../api";
import { FIT, MAX_SCALE, ZOOM_STEP, clampView, zoomAround, type View } from "../canvasView";
import { classColor } from "../classColors";
import { IconAlert, IconRedo, IconUndo } from "../Icons";
import { isEditableTarget } from "../keyboard";
import CanvasCrosshair from "./CanvasCrosshair";
import CanvasViewBar from "./CanvasViewBar";
import LabelShortcuts from "./LabelShortcuts";
import type {
  Annotation,
  AttributeDefinition,
  Bbox,
  Frame,
  FrameAnnotationWrite,
  PlateReading,
  Project,
  ProjectClass,
  SuggestedBox,
} from "../types";

interface Props {
  project: Project;
  frame: Frame;
  /** Bumped by the class editor; the canvas reloads its class list. */
  classesVersion?: number;
  onSaved?: (frame: Frame) => void;
  /** Told whenever the frame gains or loses unsaved boxes, so the
   *  queue can refuse to walk away from them silently. */
  onDirtyChange?: (dirty: boolean) => void;
  /** Called after the frame is skipped, so the queue moves on. */
  onRejected?: (frame: Frame) => void;
  /** Called after the frame is deleted for good. Separate from
   *  onRejected because the frame no longer exists - there is nothing
   *  left to put back. */
  onDeleted?: (frameId: string) => void;
  /** Moving between frames, shown in the toolbar with the other actions. */
  nav?: React.ReactNode;
  /** Step to the next or previous frame in the queue - the same move as
   *  the nav strip's buttons, so unsaved boxes still ask first. */
  onStep?: (by: 1 | -1) => void;
  /** Open the next frame straight after a save. The frame was just
   *  saved, so there is nothing to lose and nothing should ask. Offering
   *  it is what turns on "Save & next". */
  onAdvance?: () => void;
}

/** A box on screen. `model` marks one the model put there that no person
 *  has saved yet, with its score where there is one. Shown, never sent:
 *  the server decides what a saved box is. */
type Box = FrameAnnotationWrite & { model?: { confidence: number | null } };

type Handle = "nw" | "n" | "ne" | "e" | "se" | "s" | "sw" | "w";
const HANDLES: Handle[] = ["nw", "n", "ne", "e", "se", "s", "sw", "w"];

/** What the mouse is doing. Box geometry is in full-frame pixels; a pan
 *  is in screen pixels. Only one is ever in flight, and the window
 *  listeners read it from a ref so they never see a stale closure
 *  between one event and the next. A move or resize carries the boxes
 *  as they were before it, which is what undo goes back to. */
type Drag =
  | { kind: "draw"; x1: number; y1: number; x2: number; y2: number }
  | { kind: "press"; index: number; x: number; y: number; clientX: number; clientY: number }
  | { kind: "move"; index: number; startX: number; startY: number; origin: Bbox; before: Box[] }
  | { kind: "resize"; index: number; handle: Handle; origin: Bbox; before: Box[] }
  | { kind: "pan"; startX: number; startY: number; origin: View };

/** Boxes smaller than this in either dimension are accidental clicks,
 *  not labels. In full-frame pixels. */
const MIN_BOX_SIDE = 2;
const NUDGE = 1;
const NUDGE_FAST = 10;
/** How far, in screen pixels, a press on a box may wander and still be
 *  a click that selects it rather than the start of a new box. */
const CLICK_SLOP = 4;
/** A box this small on either side is hard to place without zooming -
 *  which is the usual state of a gantry plate. */
const SMALL_BOX_SIDE = 16;
/** Where a duplicate lands, so it is visibly a second box. */
const DUPLICATE_OFFSET = 12;
const HISTORY_LIMIT = 100;
/** On-screen sizes of the overlay's furniture, in CSS pixels. */
const HANDLE_PX = 9;
const LABEL_PX = 12;

function clamp(value: number, low: number, high: number): number {
  return Math.min(high, Math.max(low, value));
}

function normalise(b: Bbox): Bbox {
  return [Math.min(b[0], b[2]), Math.min(b[1], b[3]), Math.max(b[0], b[2]), Math.max(b[1], b[3])];
}

/** Shift a box without letting it leave the frame - the shift is limited,
 *  the box is never squashed. */
function shifted(b: Bbox, dx: number, dy: number, width: number, height: number): Bbox {
  const sx = clamp(dx, -b[0], width - b[2]);
  const sy = clamp(dy, -b[1], height - b[3]);
  return [b[0] + sx, b[1] + sy, b[2] + sx, b[3] + sy];
}

/** Keep a dragged edge at least MIN_BOX_SIDE from the edge it pivots on.
 *
 *  Crossing over is still allowed - that is the flip - but the moving
 *  edge cannot land on the anchor, which would make a box of no area
 *  that the server rejects on save and the user cannot see to fix. If
 *  the minimum does not fit on the side being approached, it goes to
 *  the other side, so a box pinned against the frame edge still resists
 *  rather than collapsing.
 */
function withMinimumSpan(anchor: number, moving: number, limit: number): number {
  const next = moving >= anchor ? Math.max(moving, anchor + MIN_BOX_SIDE) : Math.min(moving, anchor - MIN_BOX_SIDE);
  if (next < 0) return Math.min(anchor + MIN_BOX_SIDE, limit);
  if (next > limit) return Math.max(anchor - MIN_BOX_SIDE, 0);
  return next;
}

/** Move the edge(s) a handle names to the pointer, then normalise so
 *  dragging past the opposite edge flips the box instead of inverting. */
function resized(origin: Bbox, handle: Handle, px: number, py: number, width: number, height: number): Bbox {
  const [x1, y1, x2, y2] = origin;
  // The anchor is the edge that is not moving - the box pivots on it.
  const nx = handle.includes("w")
    ? withMinimumSpan(x2, px, width)
    : handle.includes("e")
      ? withMinimumSpan(x1, px, width)
      : null;
  const ny = handle.includes("n")
    ? withMinimumSpan(y2, py, height)
    : handle.includes("s")
      ? withMinimumSpan(y1, py, height)
      : null;
  const next: Bbox = [
    handle.includes("w") ? (nx as number) : x1,
    handle.includes("n") ? (ny as number) : y1,
    handle.includes("e") ? (nx as number) : x2,
    handle.includes("s") ? (ny as number) : y2,
  ];
  return normalise(next);
}

function sameBox(a: Bbox, b: Bbox): boolean {
  return a[0] === b[0] && a[1] === b[1] && a[2] === b[2] && a[3] === b[3];
}

/** A loaded annotation, carried with its id so saving it back keeps it
 *  the same row rather than a fresh one. */
function fromAnnotation(a: Annotation): Box {
  const box: Box = { id: a.id, class_id: a.class_id, bbox_json: a.bbox_json, attributes: a.attributes };
  if (a.source === "model") box.model = { confidence: a.confidence ?? null };
  return box;
}

/** A model's box as an unsaved one. No id: it is not a row yet, and
 *  saving is what makes it one. */
function fromSuggestion(s: SuggestedBox): Box {
  return {
    id: null,
    class_id: null,
    bbox_json: s.bbox_json as Bbox,
    attributes: {},
    model: { confidence: s.detector_confidence ?? null },
  };
}

/** What the server is sent: the box, without what only the screen needs. */
function toWrite(b: Box): FrameAnnotationWrite {
  return { id: b.id, class_id: b.class_id, bbox_json: b.bbox_json, attributes: b.attributes };
}

/** Black or white, whichever reads on a class colour. */
function textOn(hex: string): string {
  const n = parseInt(hex.slice(1), 16);
  const luminance = (0.299 * ((n >> 16) & 255) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) / 255;
  return luminance > 0.62 ? "#111318" : "#ffffff";
}

/** What was copied, and off what size of frame. Module-level so it
 *  survives moving to the next frame, which is the whole point of
 *  copying: the same vehicles are usually still there. */
let clipboard: { boxes: FrameAnnotationWrite[]; width: number; height: number } | null = null;

/** Plate text is never carried over: it belongs to one plate, and a
 *  copied box is a guess about where a vehicle is, not which one. */
function pasteable(b: Box): FrameAnnotationWrite {
  const { plate_text: _plate, ...attributes } = b.attributes ?? {};
  return { id: null, class_id: b.class_id, bbox_json: b.bbox_json, attributes };
}

// --- remembered preferences ------------------------------------------------

interface ViewPrefs {
  labels: boolean;
  brightness: number;
  contrast: number;
}

const DEFAULT_PREFS: ViewPrefs = { labels: true, brightness: 1, contrast: 1 };
const PREFS_KEY = "anpr:canvas-view";
const drawClassKey = (projectId: string) => `anpr:draw-class:${projectId}`;

function readPrefs(): ViewPrefs {
  try {
    const raw = window.localStorage.getItem(PREFS_KEY);
    return raw ? { ...DEFAULT_PREFS, ...(JSON.parse(raw) as Partial<ViewPrefs>) } : DEFAULT_PREFS;
  } catch {
    return DEFAULT_PREFS;
  }
}

function writePrefs(prefs: ViewPrefs): void {
  try {
    window.localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // Private mode or storage full: the view just will not be remembered.
  }
}

function readDrawClass(projectId: string): number | null {
  try {
    const raw = window.localStorage.getItem(drawClassKey(projectId));
    return raw === null ? null : Number(raw);
  } catch {
    return null;
  }
}

function writeDrawClass(projectId: string, classId: number | null): void {
  try {
    if (classId === null) window.localStorage.removeItem(drawClassKey(projectId));
    else window.localStorage.setItem(drawClassKey(projectId), String(classId));
  } catch {
    // As above.
  }
}

/**
 * Label a frame: draw boxes, move and resize them, give each a class,
 * and save the lot as the frame's complete set - from the keyboard
 * wherever it matters.
 *
 * Every coordinate this component stores is a full-frame pixel. The
 * overlay is an SVG whose viewBox *is* the frame, stretched over the
 * image, so geometry is drawn in frame pixels and the browser scales
 * it. Mouse positions are mapped through the image's rectangle on every
 * event rather than cached, so a resize - or a zoom - mid-drag cannot
 * skew a box.
 *
 * A drag is tracked on the window once it starts, so leaving the image
 * does not cancel it - the box just clamps to the edge.
 *
 * Shortcuts are on the window, like the review panel's, and are
 * ignored while typing into a field. Number keys assign a class by its
 * position in the project's list, which is what makes a frame with
 * four vehicles labellable without touching the mouse after drawing.
 * A new box starts with the class last given, because most boxes on a
 * frame are the same kind of thing as the one before.
 */
function LabelCanvas({
  project,
  frame,
  classesVersion = 0,
  onSaved,
  onDirtyChange,
  onRejected,
  onDeleted,
  nav,
  onStep,
  onAdvance,
}: Props) {
  const [boxes, setBoxes] = useState<Box[]>([]);
  const [classes, setClasses] = useState<ProjectClass[]>([]);
  const [attributeDefs, setAttributeDefs] = useState<AttributeDefinition[]>([]);
  const [plateReadings, setPlateReadings] = useState<PlateReading[]>([]);
  const [selected, setSelected] = useState<number | null>(null);
  const [hovered, setHovered] = useState<number | null>(null);
  const [drag, setDrag] = useState<Drag | null>(null);
  const [dirty, setDirty] = useState(false);
  // How many of the boxes on screen came from the model and have
  // not been saved. Shown so nobody mistakes a suggestion for work
  // someone already did.
  const [suggested, setSuggested] = useState(0);
  // Whether the user has touched this frame since it opened, read by
  // the loader from a ref because it lands after that decision was
  // made.
  const working = useRef(false);

  /** The user has changed something. Both the flag the rest of the
   *  app reads and the ref the loader checks. */
  function markWorked() {
    working.current = true;
    setDirty(true);
  }
  const [saving, setSaving] = useState(false);
  // Saving is how the model's boxes are confirmed, so a frame that
  // opened with classified model boxes can be saved untouched - "the
  // model got it right" is the commonest answer, and it used to need a
  // pointless edit first. Classless suggestions still need a class.
  const canSave = dirty || (suggested > 0 && boxes.every((b) => b.class_id !== null));
  const [skipping, setSkipping] = useState(false);
  const [confirmingSkip, setConfirmingSkip] = useState(false);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // A word about something that happened off to the side - a copy, a
  // paste - that fades on its own.
  const [notice, setNotice] = useState<string | null>(null);
  const imgRef = useRef<HTMLImageElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const viewportRef = useRef<HTMLDivElement>(null);
  // The frame's on-screen size: as large as fits the space left, at the
  // frame's own proportions. Null where nothing can be measured (a test
  // without layout), and the image then keeps its natural size.
  const [fitted, setFitted] = useState<{ width: number; height: number } | null>(null);
  // The full-size image is decoded and written on the server the first
  // time it is asked for, so it can fail where the thumbnail did not -
  // a full disk, most often. Without saying so the frame is just black.
  const [imageFailed, setImageFailed] = useState(false);

  // --- view: zoom, pan, what is drawn ----------------------------------------

  const [view, setView] = useState<View>(FIT);
  const viewRef = useRef<View>(FIT);
  const [prefs, setPrefs] = useState<ViewPrefs>(readPrefs);
  const [boxesHidden, setBoxesHidden] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  // Space held down: the mouse pans instead of drawing.
  const [spaceHeld, setSpaceHeld] = useState(false);
  const [classFilter, setClassFilter] = useState("");
  // The class a newly drawn box starts with: the last one given, per
  // project, until someone picks another.
  const [drawClass, setDrawClassState] = useState<number | null>(() => readDrawClass(project.id));

  function setDrawClass(classId: number | null) {
    setDrawClassState(classId);
    writeDrawClass(project.id, classId);
  }

  function updatePrefs(change: Partial<ViewPrefs>) {
    setPrefs((prev) => {
      const next = { ...prev, ...change };
      writePrefs(next);
      return next;
    });
  }

  useEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport || typeof ResizeObserver === "undefined") return;
    const fit = () => {
      const { clientWidth, clientHeight } = viewport;
      if (clientWidth <= 0 || clientHeight <= 0 || frame.width <= 0 || frame.height <= 0) return;
      const scale = Math.min(clientWidth / frame.width, clientHeight / frame.height);
      setFitted({ width: Math.floor(frame.width * scale), height: Math.floor(frame.height * scale) });
    };
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(viewport);
    return () => observer.disconnect();
  }, [frame.width, frame.height]);

  /** Apply a view, kept where it is useful. Without a measured layout
   *  there is nothing to magnify, so the view stays at fit. */
  function showView(next: View) {
    const viewport = viewportRef.current;
    if (!fitted || !viewport) return;
    const kept = clampView(next, fitted, { width: viewport.clientWidth, height: viewport.clientHeight });
    viewRef.current = kept;
    setView(kept);
  }

  // A resized window moves the layout under a magnified frame; keep it
  // within bounds rather than stranding it half off-screen.
  useEffect(() => {
    showView(viewRef.current);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fitted]);

  /** Magnify around a point on screen, keeping that point still. */
  function zoomAt(scale: number, clientX: number, clientY: number) {
    const stage = stageRef.current;
    if (!stage) return;
    const rect = stage.getBoundingClientRect();
    showView(zoomAround(viewRef.current, scale, clientX - rect.left, clientY - rect.top));
  }

  /** Magnify around the middle of the viewport - the keyboard's zoom. */
  function zoomCentre(scale: number) {
    const viewport = viewportRef.current;
    if (!viewport) return;
    const rect = viewport.getBoundingClientRect();
    zoomAt(scale, rect.left + rect.width / 2, rect.top + rect.height / 2);
  }

  /** One screen pixel for one frame pixel - the honest view of what the
   *  model will see. Never less than fit. */
  function actualPixels() {
    if (!fitted) return;
    zoomCentre(Math.max(1, frame.width / fitted.width));
  }

  /** Bring a box to the middle of the view when the frame is magnified
   *  and the box was picked from the list rather than on the image. */
  function reveal(b: Bbox) {
    const viewport = viewportRef.current;
    const current = viewRef.current;
    if (!fitted || !viewport || current.scale <= 1) return;
    const { clientWidth: vw, clientHeight: vh } = viewport;
    const cx = (((b[0] + b[2]) / 2) / frame.width) * fitted.width;
    const cy = (((b[1] + b[3]) / 2) / frame.height) * fitted.height;
    showView({
      scale: current.scale,
      x: vw / 2 - (vw - fitted.width) / 2 - cx * current.scale,
      y: vh / 2 - (vh - fitted.height) / 2 - cy * current.scale,
    });
  }

  // The wheel zooms. Registered by hand because React's wheel listener
  // is passive and cannot stop the page scrolling instead.
  useEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport) return;
    const wheel = (e: WheelEvent) => {
      if (!fitted) return;
      e.preventDefault();
      const delta = clamp(e.deltaY, -120, 120);
      zoomAt(viewRef.current.scale * Math.exp(-delta * 0.0025), e.clientX, e.clientY);
    };
    viewport.addEventListener("wheel", wheel, { passive: false });
    return () => viewport.removeEventListener("wheel", wheel);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fitted]);

  // Transient notices clear themselves.
  useEffect(() => {
    if (notice === null) return;
    const timer = window.setTimeout(() => setNotice(null), 1800);
    return () => window.clearTimeout(timer);
  }, [notice]);

  const dragRef = useRef<Drag | null>(null);
  // Mirrors `boxes`, written the moment boxes change rather than after
  // the render, so a mouseup can append and select in one step and two
  // changes in one tick both land.
  const boxesRef = useRef<Box[]>([]);
  useEffect(() => {
    boxesRef.current = boxes;
  }, [boxes]);

  // --- history -------------------------------------------------------------

  // Every committed change pushes what was there before. A run of the
  // same small change - nudging one box, typing into one field - is one
  // step, not one per keypress.
  const past = useRef<Box[][]>([]);
  const future = useRef<Box[][]>([]);
  const lastChange = useRef<string | null>(null);
  // The boxes as last loaded or saved, so undoing all the way back
  // reads as "nothing unsaved" again.
  const savedBoxes = useRef<Box[]>([]);

  function setBoxesNow(next: Box[]) {
    boxesRef.current = next;
    setBoxes(next);
  }

  function remember(before: Box[], coalesce: string | null = null) {
    if (coalesce === null || coalesce !== lastChange.current) {
      past.current = [...past.current.slice(-(HISTORY_LIMIT - 1)), before];
    }
    future.current = [];
    lastChange.current = coalesce;
  }

  /** Change the boxes as one step the user can undo. */
  function change(update: (prev: Box[]) => Box[], coalesce: string | null = null) {
    const before = boxesRef.current;
    const after = update(before);
    if (after === before) return;
    remember(before, coalesce);
    setBoxesNow(after);
    markWorked();
  }

  function restore(next: Box[]) {
    lastChange.current = null;
    working.current = true;
    setBoxesNow(next);
    setSelected((s) => (s !== null && s < next.length ? s : null));
    setDirty(next !== savedBoxes.current);
  }

  function undo() {
    const previous = past.current[past.current.length - 1];
    if (!previous) return;
    past.current = past.current.slice(0, -1);
    future.current = [boxesRef.current, ...future.current];
    restore(previous);
  }

  function redo() {
    const next = future.current[0];
    if (!next) return;
    future.current = future.current.slice(1);
    past.current = [...past.current, boxesRef.current];
    restore(next);
  }

  function describe(e: unknown): string {
    return e instanceof ApiError ? e.message : String(e);
  }

  useEffect(() => {
    onDirtyChange?.(dirty);
    // On the way out the work is gone, so nothing downstream should
    // still believe this frame has unsaved boxes - it would offer to
    // discard something that no longer exists.
    return () => onDirtyChange?.(false);
    // onDirtyChange is a callback prop; re-running on its identity
    // would fire on every parent render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dirty]);

  useEffect(() => {
    let cancelled = false;
    working.current = false;
    // Both at once, and written once. Fetching the suggestions after
    // the annotations left a second window in which they landed on
    // top of a box the user had already drawn and wiped it out.
    //
    // Suggestions are what the model found. They are not labels:
    // nothing is written until Save, which makes correcting one the
    // same gesture as accepting it. A failure to fetch them leaves an
    // empty canvas rather than an error - drawing by hand still works.
    Promise.all([
      api.getFrameAnnotations(frame.id),
      api.getFrameSuggestions(frame.id).catch(() => []),
    ])
      .then(([annotations, suggestions]) => {
        if (cancelled) return;
        // Someone started drawing while this was in flight. Their
        // work wins: overwriting it with what the frame looked like
        // before they touched it is the worst thing this could do.
        if (working.current) return;
        // A frame the model detected a plate in used to open
        // completely empty, and had to be drawn from scratch next to
        // a review screen that already knew where the plate was.
        const startFrom = annotations.length > 0 ? annotations.map(fromAnnotation) : suggestions.map(fromSuggestion);
        savedBoxes.current = startFrom;
        past.current = [];
        future.current = [];
        setBoxesNow(startFrom);
        // An imported dataset's boxes are stored rows, but still only
        // the model's until someone saves them - say so, like any other
        // suggestion.
        setSuggested(
          annotations.length > 0 ? annotations.filter((a) => a.source === "model").length : suggestions.length,
        );
        setSelected(null);
        setDirty(false);
        setError(null);
      })
      .catch((e) => !cancelled && setError(describe(e)));
    return () => {
      cancelled = true;
    };
  }, [frame.id]);

  useEffect(() => {
    let cancelled = false;
    api
      .getClassSchema(project.id)
      .then((list) => !cancelled && setClasses(list))
      .catch((e) => !cancelled && setError(describe(e)));
    return () => {
      cancelled = true;
    };
  }, [project.id, classesVersion]);

  // Loaded once, not per frame: what a box can carry is a property of
  // the domain, not of the frame being looked at. A failure here leaves
  // the list empty and the panel unrendered rather than taking the
  // canvas down - boxes and classes are the job, attributes are extra.
  useEffect(() => {
    let cancelled = false;
    api
      .listAttributeDefinitions()
      .then((list) => !cancelled && setAttributeDefs(list))
      .catch(() => !cancelled && setAttributeDefs([]));
    return () => {
      cancelled = true;
    };
  }, []);

  // What the model read on this frame, so a labeller is not retyping a
  // plate it already has. Per frame, like the image. A failure leaves
  // the list empty rather than taking the canvas down - suggestions are
  // a convenience, boxes are the job.
  useEffect(() => {
    let cancelled = false;
    api
      .getFramePlateReadings(frame.id)
      .then((list) => !cancelled && setPlateReadings(list))
      .catch(() => !cancelled && setPlateReadings([]));
    return () => {
      cancelled = true;
    };
  }, [frame.id]);

  /** Set one attribute on the selected box.
   *
   *  `undefined` clears it, and clearing removes the key rather than
   *  writing a blank - the server stores it that way, so sending it that
   *  way keeps what is on screen and what is in the database the same
   *  shape. Typing into one field is one undo step. */
  function setAttribute(key: string, value: string | boolean | undefined) {
    updateSelected((b) => {
      const next = { ...b.attributes };
      if (value === undefined || value === "") delete next[key];
      else next[key] = value;
      return { ...b, attributes: next };
    }, `attribute:${selected}:${key}`);
  }

  /** Mouse position -> full-frame pixels, clamped to the frame. */
  function toFrame(clientX: number, clientY: number): { x: number; y: number } {
    const rect = imgRef.current?.getBoundingClientRect();
    if (!rect || rect.width === 0 || rect.height === 0) return { x: 0, y: 0 };
    return {
      x: clamp(((clientX - rect.left) / rect.width) * frame.width, 0, frame.width),
      y: clamp(((clientY - rect.top) / rect.height) * frame.height, 0, frame.height),
    };
  }

  function updateDrag(next: Drag | null) {
    dragRef.current = next;
    setDrag(next);
  }

  /** Abandon a drag in progress, or deselect if there is none.
   *
   *  A move or resize has already written its geometry by the time this
   *  runs, so cancelling has to put the box back - otherwise it stays
   *  where it was dragged while Save sits disabled, and the edit is
   *  stranded somewhere the user cannot commit or undo.
   */
  function cancelDrag() {
    const d = dragRef.current;
    if (!d) {
      if (helpOpen) setHelpOpen(false);
      else setSelected(null);
      return;
    }
    if (d.kind === "move" || d.kind === "resize") setBox(d.index, d.origin);
    updateDrag(null);
  }

  /** Live geometry during a drag. Not a step of its own: the drag as a
   *  whole becomes one when it ends. */
  function setBox(index: number, bbox: Bbox) {
    setBoxesNow(boxesRef.current.map((b, i) => (i === index ? { ...b, bbox_json: bbox } : b)));
  }

  function updateSelected(update: (box: Box) => Box, coalesce: string | null = null) {
    if (selected === null) return;
    change((prev) => prev.map((b, i) => (i === selected ? update(b) : b)), coalesce);
  }

  // --- mouse ---------------------------------------------------------------

  /** A middle-button drag, or any drag with Space held, moves the view. */
  function isPanGesture(e: React.MouseEvent) {
    return e.button === 1 || (e.button === 0 && spaceHeld);
  }

  function startStage(e: React.MouseEvent) {
    if (isPanGesture(e)) {
      e.preventDefault();
      if (view.scale > 1) updateDrag({ kind: "pan", startX: e.clientX, startY: e.clientY, origin: viewRef.current });
      return;
    }
    if (e.button !== 0) return;
    e.preventDefault();
    const p = toFrame(e.clientX, e.clientY);
    setSelected(null);
    updateDrag({ kind: "draw", x1: p.x, y1: p.y, x2: p.x, y2: p.y });
  }

  /**
   * A press on a box. Only the selected box moves when dragged.
   *
   * A press on any other box selects it if the mouse comes up where it
   * went down, and starts a new box if the mouse moves: a number plate
   * sits inside its vehicle's box, so a canvas where dragging inside a
   * box always moved it was a canvas that could not label plates. Shift
   * draws even inside the selected box.
   */
  function startMove(e: React.MouseEvent, index: number) {
    // Left to the stage, which pans.
    if (isPanGesture(e)) return;
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const p = toFrame(e.clientX, e.clientY);
    if (e.shiftKey) {
      setSelected(null);
      updateDrag({ kind: "draw", x1: p.x, y1: p.y, x2: p.x, y2: p.y });
      return;
    }
    if (index !== selected) {
      setSelected(index);
      updateDrag({ kind: "press", index, x: p.x, y: p.y, clientX: e.clientX, clientY: e.clientY });
      return;
    }
    updateDrag({
      kind: "move",
      index,
      startX: p.x,
      startY: p.y,
      origin: boxes[index].bbox_json,
      before: boxesRef.current,
    });
  }

  function startResize(e: React.MouseEvent, index: number, handle: Handle) {
    if (isPanGesture(e)) return;
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    updateDrag({ kind: "resize", index, handle, origin: boxes[index].bbox_json, before: boxesRef.current });
  }

  function apply(d: Drag, e: MouseEvent): Drag {
    if (d.kind === "pan") {
      showView({ ...d.origin, x: d.origin.x + e.clientX - d.startX, y: d.origin.y + e.clientY - d.startY });
      return d;
    }
    const { x: px, y: py } = toFrame(e.clientX, e.clientY);
    switch (d.kind) {
      case "press":
        // Still a click until the mouse has really moved.
        if (Math.hypot(e.clientX - d.clientX, e.clientY - d.clientY) < CLICK_SLOP) return d;
        setSelected(null);
        return { kind: "draw", x1: d.x, y1: d.y, x2: px, y2: py };
      case "draw":
        return { ...d, x2: px, y2: py };
      case "move":
        setBox(d.index, shifted(d.origin, px - d.startX, py - d.startY, frame.width, frame.height));
        return d;
      case "resize":
        setBox(d.index, resized(d.origin, d.handle, px, py, frame.width, frame.height));
        return d;
    }
  }

  function finish(d: Drag, e: MouseEvent) {
    updateDrag(null);
    // A pan has nothing to keep; a press that never moved was a click,
    // and selected its box when it went down.
    if (d.kind === "pan" || d.kind === "press") return;
    const { x: px, y: py } = toFrame(e.clientX, e.clientY);
    if (d.kind === "draw") {
      const [x1, y1, x2, y2] = normalise([d.x1, d.y1, px, py]);
      if (x2 - x1 < MIN_BOX_SIDE || y2 - y1 < MIN_BOX_SIDE) return;
      const startClass = drawClass !== null && classes.some((c) => c.id === drawClass) ? drawClass : null;
      const drawnBox: Box = { id: null, class_id: startClass, bbox_json: [x1, y1, x2, y2], attributes: {} };
      change((prev) => [...prev, drawnBox]);
      setSelected(boxesRef.current.length - 1);
      // A box drawn while the others are hidden has to be seen to be
      // adjusted.
      setBoxesHidden(false);
      return;
    }
    const final =
      d.kind === "move"
        ? shifted(d.origin, px - d.startX, py - d.startY, frame.width, frame.height)
        : resized(d.origin, d.handle, px, py, frame.width, frame.height);
    setBox(d.index, final);
    if (!sameBox(final, d.origin)) {
      remember(d.before);
      markWorked();
    }
  }

  const dragging = drag !== null;
  useEffect(() => {
    if (!dragging) return;
    const move = (e: MouseEvent) => {
      const d = dragRef.current;
      if (!d) return;
      updateDrag(apply(d, e));
    };
    const up = (e: MouseEvent) => {
      const d = dragRef.current;
      if (!d) return;
      finish(d, e);
    };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
    return () => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
    };
    // frame and the setters are stable for the life of this instance.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dragging]);

  // --- editing ---------------------------------------------------------------

  function cycle(direction: 1 | -1) {
    if (boxes.length === 0) return;
    if (selected === null) {
      setSelected(direction === 1 ? 0 : boxes.length - 1);
      return;
    }
    setSelected((selected + direction + boxes.length) % boxes.length);
  }

  function deleteSelected() {
    if (selected === null) return;
    const remaining = boxes.length - 1;
    change((prev) => prev.filter((_, i) => i !== selected));
    // Stay where the user was working rather than dropping them out of
    // the frame entirely: the box that slid into this slot, or the last
    // one if they deleted the end of the list.
    setSelected(remaining === 0 ? null : Math.min(selected, remaining - 1));
  }

  function clearAll() {
    if (boxes.length === 0) return;
    change(() => []);
    setSelected(null);
    setNotice("Cleared every box - Ctrl+Z brings them back");
  }

  function assignClass(classId: number | null) {
    updateSelected((b) => ({ ...b, class_id: classId }));
    if (classId !== null) setDrawClass(classId);
  }

  /** A class picked from the legend or a number key: the selected box's,
   *  or with nothing selected, the class the next box starts with. */
  function pickClass(classId: number | null) {
    if (selected !== null) assignClass(classId);
    else setDrawClass(classId);
  }

  function nudge(dx: number, dy: number) {
    if (selected === null) return;
    const before = boxes[selected].bbox_json;
    const after = shifted(before, dx, dy, frame.width, frame.height);
    if (sameBox(before, after)) return;
    change((prev) => prev.map((b, i) => (i === selected ? { ...b, bbox_json: after } : b)), `nudge:${selected}`);
  }

  function copy() {
    const source = selected !== null ? [boxes[selected]] : boxes;
    if (source.length === 0) return;
    clipboard = { boxes: source.map(pasteable), width: frame.width, height: frame.height };
    setNotice(`Copied ${source.length} box${source.length === 1 ? "" : "es"} - Ctrl+V pastes on any frame`);
  }

  function paste() {
    if (!clipboard || clipboard.boxes.length === 0) return;
    // A frame of another size gets the same boxes in the same place
    // relative to the picture, not the same pixels.
    const sx = frame.width / clipboard.width;
    const sy = frame.height / clipboard.height;
    const pasted: Box[] = clipboard.boxes.map((b) => ({
      ...b,
      bbox_json: [
        clamp(b.bbox_json[0] * sx, 0, frame.width),
        clamp(b.bbox_json[1] * sy, 0, frame.height),
        clamp(b.bbox_json[2] * sx, 0, frame.width),
        clamp(b.bbox_json[3] * sy, 0, frame.height),
      ] as Bbox,
    }));
    change((prev) => [...prev, ...pasted]);
    setSelected(boxesRef.current.length - 1);
    setBoxesHidden(false);
    setNotice(`Pasted ${pasted.length} box${pasted.length === 1 ? "" : "es"}`);
  }

  function duplicate() {
    if (selected === null) return;
    const original = boxes[selected];
    const copyBox: Box = {
      ...pasteable(original),
      bbox_json: shifted(original.bbox_json, DUPLICATE_OFFSET, DUPLICATE_OFFSET, frame.width, frame.height),
    };
    change((prev) => [...prev, copyBox]);
    setSelected(boxesRef.current.length - 1);
  }

  /** Select a box from the list, bringing it into view if zoomed. */
  function selectFromList(index: number) {
    setSelected(index);
    reveal(boxes[index].bbox_json);
  }

  // --- keyboard ------------------------------------------------------------

  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      // Ctrl/Cmd+S first, and deliberately before the typing guard:
      // everywhere else it saves from inside a text field, and the
      // attributes panel is where a user now does real typing. Bare "S"
      // stays blocked - it belongs in the plate they are halfway
      // through, not in a save. Ctrl/Cmd+Enter is the same for
      // "save and go on", which is how a typed plate gets finished.
      if ((e.ctrlKey || e.metaKey) && (e.key === "s" || e.key === "S")) {
        e.preventDefault();
        if (canSave && !saving) save();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
        e.preventDefault();
        saveAndNext();
        return;
      }
      if (isEditableTarget(e.target)) return;
      if (e.ctrlKey || e.metaKey) {
        const k = e.key.toLowerCase();
        if (k === "z" && !e.shiftKey) {
          e.preventDefault();
          undo();
        } else if ((k === "z" && e.shiftKey) || k === "y") {
          e.preventDefault();
          redo();
        } else if (k === "c") {
          copy();
        } else if (k === "v") {
          e.preventDefault();
          paste();
        } else if (k === "d") {
          e.preventDefault();
          duplicate();
        }
        // Ctrl/Cmd with an arrow moves between frames, not pixels. That
        // belongs to the nav strip; nudging here too would shift the
        // box on the way out.
        return;
      }
      const step = e.shiftKey ? NUDGE_FAST : NUDGE;
      switch (e.key) {
        case "]":
          cycle(1);
          break;
        case "[":
          cycle(-1);
          break;
        case "Escape":
          cancelDrag();
          break;
        case "Delete":
        case "Backspace":
          if (selected !== null) e.preventDefault();
          deleteSelected();
          break;
        case "ArrowLeft":
          if (selected !== null) e.preventDefault();
          nudge(-step, 0);
          break;
        case "ArrowRight":
          if (selected !== null) e.preventDefault();
          nudge(step, 0);
          break;
        case "ArrowUp":
          if (selected !== null) e.preventDefault();
          nudge(0, -step);
          break;
        case "ArrowDown":
          if (selected !== null) e.preventDefault();
          nudge(0, step);
          break;
        case "s":
        case "S":
          if (canSave && !saving) save();
          break;
        case "Enter":
          // A focused button answers Enter itself; doing it here as
          // well would act twice.
          if (e.target instanceof HTMLButtonElement) break;
          e.preventDefault();
          saveAndNext();
          break;
        case "d":
        case "D":
          onStep?.(1);
          break;
        case "a":
        case "A":
          onStep?.(-1);
          break;
        case "h":
        case "H":
          setBoxesHidden((hidden) => !hidden);
          break;
        case "l":
        case "L":
          updatePrefs({ labels: !prefs.labels });
          break;
        case "f":
        case "F":
          showView(FIT);
          break;
        case "+":
        case "=":
          zoomCentre(viewRef.current.scale * ZOOM_STEP);
          break;
        case "-":
        case "_":
          zoomCentre(viewRef.current.scale / ZOOM_STEP);
          break;
        case "?":
          setHelpOpen((open) => !open);
          break;
        case " ":
          // Held, it turns the mouse into a hand. Kept from scrolling
          // the page or pressing whatever button has focus.
          e.preventDefault();
          setSpaceHeld(true);
          break;
        case "0":
          pickClass(null);
          break;
        default: {
          // 1-9: the class at that position in the project's list.
          if (/^[1-9]$/.test(e.key)) {
            const cls = classes[Number(e.key) - 1];
            if (cls) pickClass(cls.id);
          }
        }
      }
    }
    function handleKeyUp(e: KeyboardEvent) {
      if (e.key === " ") setSpaceHeld(false);
    }
    const letGo = () => setSpaceHeld(false);
    window.addEventListener("keydown", handleKeyDown);
    window.addEventListener("keyup", handleKeyUp);
    window.addEventListener("blur", letGo);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("keyup", handleKeyUp);
      window.removeEventListener("blur", letGo);
    };
    // Re-registered every render so the handler always sees current
    // state - the same shape the review panel uses.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  });

  // --- saving --------------------------------------------------------------

  async function save(options: { advance?: boolean } = {}) {
    // What is being sent, held by identity. Editing replaces the array,
    // so this is how the response knows whether it is still describing
    // what the user has on screen.
    const sent = boxes;
    const selectedId = selected !== null ? boxes[selected].id : null;
    // A box drawn a moment ago has no id yet, so matching by id would
    // deselect it the instant it is saved - which closes the attributes
    // panel under someone who has just typed a plate into it. Its
    // position in the sent order is preserved by the reordering below,
    // so that is what to fall back to.
    const selectedIndex = selected;
    setSaving(true);
    try {
      const saved = await api.saveFrameAnnotations(frame.id, sent.map(toWrite));
      onSaved?.({ ...frame, status: "labeled" });
      setError(null);
      // Whatever came from the model is the human's now.
      setSuggested(0);

      if (boxesRef.current !== sent) {
        // The user kept working while the request was out. Their boxes
        // win - adopting the response here would silently undo whatever
        // they just did, and the frame still has changes to send. And
        // they are still working, so this is no moment to move on.
        return;
      }

      // Server order is by updated_at, so an edited box can come back in
      // a different position. Put them back in the order they were sent
      // so the canvas does not reshuffle under the user, with anything
      // new appended.
      const byId = new Map(saved.map((a) => [a.id, a]));
      const inSentOrder = sent.flatMap((box) => (box.id && byId.has(box.id) ? [byId.get(box.id)!] : []));
      const seen = new Set(inSentOrder.map((a) => a.id));
      const ordered = [...inSentOrder, ...saved.filter((a) => !seen.has(a.id))];

      const adopted = ordered.map(fromAnnotation);
      savedBoxes.current = adopted;
      // The saved boxes have ids the history does not know about;
      // stepping back past a save would send stale ones.
      past.current = [];
      future.current = [];
      lastChange.current = null;
      setBoxesNow(adopted);
      const byIdIndex = selectedId !== null ? ordered.findIndex((a) => a.id === selectedId) : -1;
      const fallback = selectedIndex !== null && selectedIndex < ordered.length ? selectedIndex : null;
      setSelected(byIdIndex >= 0 ? byIdIndex : fallback);
      setDirty(false);
      if (options.advance) onAdvance?.();
    } catch (e) {
      setError(describe(e));
    } finally {
      setSaving(false);
    }
  }

  /** Save, then straight on to the next frame. With nothing to save -
   *  a frame already done - it just moves on. */
  function saveAndNext() {
    if (saving) return;
    if (!canSave) {
      onStep?.(1);
      return;
    }
    save({ advance: true });
  }

  async function deleteForGood() {
    // Always asks, even with nothing drawn. Skipping can be undone by
    // putting the frame back; this cannot be undone at all, and the
    // two controls sit next to each other.
    if (!confirmingDelete) {
      setConfirmingDelete(true);
      return;
    }
    setConfirmingDelete(false);
    setDeleting(true);
    try {
      await api.deleteFrame(frame.id);
      setError(null);
      onDeleted?.(frame.id);
    } catch (e) {
      // The refusal worth reading is "this frame is in dataset version
      // vN", which names what is holding it.
      setError(describe(e));
    } finally {
      setDeleting(false);
    }
  }

  async function reject() {
    // Skipping throws away whatever is on the frame, so it asks first
    // for the same reason walking away from the frame does.
    if (dirty && !confirmingSkip) {
      setConfirmingSkip(true);
      return;
    }
    setConfirmingSkip(false);
    setSkipping(true);
    try {
      const updated = await api.setFrameStatus(frame.id, "rejected");
      setError(null);
      onRejected?.(updated);
    } catch (e) {
      setError(describe(e));
    } finally {
      setSkipping(false);
    }
  }

  // --- render --------------------------------------------------------------

  const classNameOf = (id: number | null) => classes.find((c) => c.id === id)?.name ?? "?";
  const colorOf = (id: number | null) => classColor(classes, id);
  const draftBox: Bbox | null = drag?.kind === "draw" ? normalise([drag.x1, drag.y1, drag.x2, drag.y2]) : null;
  const unclassified = boxes.filter((b) => b.class_id === null).length;
  const selectedBox = selected !== null ? boxes[selected] : null;
  // The overlay's handles and labels stay one size on screen at every
  // zoom: sized in frame pixels per screen pixel. Without a measured
  // layout, as a fraction of the frame instead - a fixed number of frame
  // units would render tiny on a 1920px frame and huge on a 640px one.
  const unitsPerPixel = fitted ? frame.width / (fitted.width * view.scale) : null;
  const handleSize = unitsPerPixel ? HANDLE_PX * unitsPerPixel : Math.max(6, frame.width * 0.01);
  const labelSize = unitsPerPixel ? LABEL_PX * unitsPerPixel : Math.max(11, frame.width * 0.016);
  const zoomPercent = fitted ? Math.round((fitted.width / frame.width) * view.scale * 100) : 100;
  const canUndo = past.current.length > 0;
  const canRedo = future.current.length > 0;
  const validDrawClass = drawClass !== null && classes.some((c) => c.id === drawClass) ? drawClass : null;
  const filterText = classFilter.trim().toLowerCase();
  const shownClasses = classes
    .map((c, i) => ({ cls: c, position: i }))
    .filter(({ cls }) => filterText === "" || cls.name.toLowerCase().includes(filterText));
  const countByClass = new Map<number | null, number>();
  for (const b of boxes) countByClass.set(b.class_id, (countByClass.get(b.class_id) ?? 0) + 1);
  const imageFilter =
    prefs.brightness !== 1 || prefs.contrast !== 1
      ? `brightness(${prefs.brightness}) contrast(${prefs.contrast})`
      : undefined;
  const panning = drag?.kind === "pan";

  function handlePoints(b: Bbox): Record<Handle, [number, number]> {
    const cx = (b[0] + b[2]) / 2;
    const cy = (b[1] + b[3]) / 2;
    return {
      nw: [b[0], b[1]],
      n: [cx, b[1]],
      ne: [b[2], b[1]],
      e: [b[2], cy],
      se: [b[2], b[3]],
      s: [cx, b[3]],
      sw: [b[0], b[3]],
      w: [b[0], cy],
    };
  }

  /** The class name tag on a box: above its top-left corner, or just
   *  inside it when the box touches the top of the frame. */
  function tag(box: Box, color: string) {
    const name = classNameOf(box.class_id);
    const score = box.model?.confidence;
    const scoreText = score === null || score === undefined ? null : score.toFixed(2);
    const padding = labelSize * 0.35;
    const height = labelSize * 1.35;
    const width = (name.length + (scoreText ? scoreText.length + 1 : 0)) * labelSize * 0.58 + padding * 2;
    const x = box.bbox_json[0];
    const y = box.bbox_json[1] >= height ? box.bbox_json[1] - height : box.bbox_json[1];
    const ink = textOn(color);
    return (
      <g className="label-canvas__tag" data-model={box.model ? "true" : undefined}>
        <rect x={x} y={y} width={width} height={height} rx={labelSize * 0.2} style={{ fill: color }} />
        <text
          className="label-canvas__class"
          data-testid="label-class"
          x={x + padding}
          y={y + height * 0.74}
          style={{ fontSize: labelSize, fill: ink }}
        >
          {name}
        </text>
        {scoreText && (
          <text
            className="label-canvas__score"
            x={x + padding + (name.length + 1) * labelSize * 0.58}
            y={y + height * 0.74}
            style={{ fontSize: labelSize * 0.9, fill: ink }}
          >
            {scoreText}
          </text>
        )}
      </g>
    );
  }

  return (
    <div className="label-canvas">
      {/* Every action on one line above the frame, so none of them is
          below the fold of a tall image. */}
      <div className="label-canvas__bar">
        <span className="label-canvas__info">
          frame {frame.frame_index} &middot; {boxes.length} box{boxes.length === 1 ? "" : "es"}
          {dirty && " (unsaved)"}
          {/* Said plainly: these are the model's, nothing is saved,
              and the class is still yours to pick. */}
          {suggested > 0 && dirty === false && (
            <span className="label-canvas__suggested">
              {" "}&middot; {suggested} from the model - check, set the class, then Save
            </span>
          )}
          {unclassified > 0 && <span className="label-canvas__hint"> &middot; {unclassified} without a class yet</span>}
        </span>
        {nav && <div className="label-canvas__nav">{nav}</div>}
        <span className="label-canvas__actions">
          <span className="label-canvas__history">
            <button className="btn-icon" aria-label="Undo" title="Undo (Ctrl+Z)" onClick={undo} disabled={!canUndo}>
              <IconUndo />
            </button>
            <button
              className="btn-icon"
              aria-label="Redo"
              title="Redo (Ctrl+Shift+Z)"
              onClick={redo}
              disabled={!canRedo}
            >
              <IconRedo />
            </button>
          </span>
          <button
            onClick={reject}
            disabled={saving || skipping || deleting}
            title="Not worth labelling - set it aside. This can be undone."
          >
            {confirmingSkip ? "Skip and lose boxes" : "Skip"}
          </button>
          {confirmingSkip && (
            <button onClick={() => setConfirmingSkip(false)} title="Keep working on this frame">
              Cancel
            </button>
          )}
          <button
            className="label-canvas__delete"
            onClick={deleteForGood}
            disabled={saving || skipping || deleting}
            title="Remove this frame and its image from disk. This cannot be undone."
          >
            {confirmingDelete ? "Delete for good" : "Delete"}
          </button>
          {confirmingDelete && (
            <button onClick={() => setConfirmingDelete(false)} title="Keep this frame">
              Cancel
            </button>
          )}
          <button
            className={onAdvance ? "label-canvas__save" : "btn-primary"}
            onClick={() => save()}
            disabled={saving || !canSave}
            title="Save this frame's boxes (S)"
          >
            {saving ? "Saving…" : "Save"}
          </button>
          {onAdvance && (
            <button
              className="btn-primary"
              onClick={saveAndNext}
              disabled={saving}
              title="Save, then open the next frame (Enter)"
            >
              Save &amp; next
            </button>
          )}
        </span>
      </div>

      {error && (
        <p className="label-canvas__error" role="alert">
          <IconAlert /> {error}
        </p>
      )}

      <div className="label-canvas__body">
        <div className="label-canvas__main">
          {/* The frame is fitted into whatever space is left, so the page
              never scrolls and the next frame lands in the same place. */}
          <div
            className="label-canvas__viewport"
            ref={viewportRef}
            data-pan={spaceHeld || panning ? (panning ? "active" : "ready") : undefined}
          >
            <div
              className="label-canvas__stage"
              data-testid="label-stage"
              ref={stageRef}
              onMouseDown={startStage}
              style={
                fitted
                  ? {
                      width: fitted.width,
                      height: fitted.height,
                      transform:
                        view.scale > 1 ? `translate(${view.x}px, ${view.y}px) scale(${view.scale})` : undefined,
                    }
                  : undefined
              }
            >
              <img
                ref={imgRef}
                src={api.fullFrameImageUrl(frame.id)}
                alt={`Frame ${frame.frame_index}`}
                draggable={false}
                style={imageFilter ? { filter: imageFilter } : undefined}
                onError={() => setImageFailed(true)}
                onLoad={() => setImageFailed(false)}
              />
              <svg
                className="label-canvas__overlay"
                viewBox={`0 0 ${frame.width} ${frame.height}`}
                preserveAspectRatio="none"
                aria-hidden="true"
                data-hidden={boxesHidden ? "true" : undefined}
              >
                {boxes.map((box, index) => {
                  const color = colorOf(box.class_id);
                  return (
                    <g key={box.id ?? `new-${index}`}>
                      <rect
                        className="label-canvas__box"
                        data-testid="label-box"
                        data-selected={index === selected}
                        data-hovered={index === hovered ? "true" : undefined}
                        data-model={box.model ? "true" : undefined}
                        data-unclassified={box.class_id === null ? "true" : undefined}
                        x={box.bbox_json[0]}
                        y={box.bbox_json[1]}
                        width={box.bbox_json[2] - box.bbox_json[0]}
                        height={box.bbox_json[3] - box.bbox_json[1]}
                        style={{ stroke: color, fill: color }}
                        onMouseDown={(e) => startMove(e, index)}
                      />
                      {Object.keys(box.attributes ?? {}).length > 0 && (
                        // Otherwise the only way to find out which of four
                        // vehicles already has a plate on it is to click all
                        // four.
                        <circle
                          className="label-canvas__has-attributes"
                          data-testid="label-has-attributes"
                          cx={box.bbox_json[2] - labelSize * 0.4}
                          cy={box.bbox_json[1] + labelSize * 0.4}
                          r={labelSize * 0.22}
                        />
                      )}
                      {prefs.labels && tag(box, color)}
                    </g>
                  );
                })}
                {selectedBox &&
                  selected !== null &&
                  (() => {
                    const points = handlePoints(selectedBox.bbox_json);
                    return HANDLES.map((handle) => {
                      const [hx, hy] = points[handle];
                      return (
                        <rect
                          key={handle}
                          className="label-canvas__handle"
                          data-testid="label-handle"
                          data-handle={handle}
                          x={hx - handleSize / 2}
                          y={hy - handleSize / 2}
                          width={handleSize}
                          height={handleSize}
                          onMouseDown={(e) => startResize(e, selected, handle)}
                        />
                      );
                    });
                  })()}
                {draftBox && (
                  <rect
                    className="label-canvas__draft"
                    data-testid="label-draft"
                    x={draftBox[0]}
                    y={draftBox[1]}
                    width={draftBox[2] - draftBox[0]}
                    height={draftBox[3] - draftBox[1]}
                    style={{ stroke: colorOf(validDrawClass) }}
                  />
                )}
              </svg>
              <CanvasCrosshair stage={stageRef} image={imgRef} frame={frame} enabled={!spaceHeld && !panning} />
            </div>

            {notice && (
              <div className="label-canvas__notice" role="status">
                {notice}
              </div>
            )}

            {imageFailed && (
              <div className="label-canvas__image-error" role="alert">
                <IconAlert />
                <p>
                  This frame's image could not be loaded. The server makes it from the video the first time it is opened,
                  so this usually means its disk is full or the source video is missing. Free some space (Dataset →
                  Storage), then open the frame again.
                </p>
              </div>
            )}
          </div>

          {/* How the frame is being looked at, in a strip under it. It
              used to float over the frame's corner, where it hid whatever
              was there - on gantry footage, often a plate box. */}
          <CanvasViewBar
            zoomPercent={zoomPercent}
            canZoomOut={view.scale > 1}
            canZoomIn={view.scale < MAX_SCALE}
            onZoomOut={() => zoomCentre(view.scale / ZOOM_STEP)}
            onZoomIn={() => zoomCentre(view.scale * ZOOM_STEP)}
            onFit={() => showView(FIT)}
            onActualPixels={actualPixels}
            boxesHidden={boxesHidden}
            onToggleBoxes={() => setBoxesHidden((hidden) => !hidden)}
            labelsShown={prefs.labels}
            onToggleLabels={() => updatePrefs({ labels: !prefs.labels })}
            brightness={prefs.brightness}
            contrast={prefs.contrast}
            onAdjust={updatePrefs}
          />
        </div>

        {/* Beside the frame rather than under it: choosing a box must
            not push the image around. */}
        <aside className="label-canvas__side">
          <div className="label-canvas__side-title">Selected box</div>
          {selectedBox && selected !== null ? (
            <div className="label-canvas__selected">
              <div className="label-canvas__selected-head">
                <span>
                  <span className="label-canvas__swatch" style={{ background: colorOf(selectedBox.class_id) }} />
                  Box {selected + 1} of {boxes.length}
                </span>
                <button aria-label="Delete selected box" onClick={deleteSelected}>
                  Delete
                </button>
              </div>
              <label className="label-canvas__field">
                Class
                <select
                  aria-label="Class of selected box"
                  value={selectedBox.class_id === null ? "" : String(selectedBox.class_id)}
                  onChange={(e) => assignClass(e.target.value === "" ? null : Number(e.target.value))}
                >
                  <option value="">(none)</option>
                  {classes.map((c, i) => (
                    <option key={c.id} value={String(c.id)}>
                      {i < 9 ? `${i + 1} · ` : ""}
                      {c.name}
                    </option>
                  ))}
                </select>
              </label>
              {boxFacts(selectedBox)}

              {attributeDefs.length > 0 && (
                <div className="label-canvas__attributes" data-testid="label-attributes">
                  {attributeDefs.map((definition) => {
                    const value = (selectedBox.attributes ?? {})[definition.key];
                    if (definition.type === "boolean") {
                      return (
                        <label key={definition.key} className="label-canvas__attribute label-canvas__attribute--check">
                          <input
                            type="checkbox"
                            aria-label={definition.label}
                            checked={value === true}
                            onChange={(e) => setAttribute(definition.key, e.target.checked || undefined)}
                          />
                          {definition.label}
                        </label>
                      );
                    }
                    if (definition.type === "choice") {
                      return (
                        <label key={definition.key} className="label-canvas__attribute">
                          {definition.label}{" "}
                          <select
                            aria-label={definition.label}
                            value={typeof value === "string" ? value : ""}
                            onChange={(e) => setAttribute(definition.key, e.target.value || undefined)}
                          >
                            <option value="">(none)</option>
                            {(definition.options ?? []).map((option) => (
                              <option key={option.value} value={option.value}>
                                {option.label}
                              </option>
                            ))}
                          </select>
                        </label>
                      );
                    }
                    return (
                      <label key={definition.key} className="label-canvas__attribute">
                        {definition.label}{" "}
                        <input
                          type="text"
                          aria-label={definition.label}
                          value={typeof value === "string" ? value : ""}
                          maxLength={definition.max_length ?? undefined}
                          placeholder={definition.placeholder ?? undefined}
                          onChange={(e) => setAttribute(definition.key, e.target.value)}
                        />
                      </label>
                    );
                  })}
                </div>
              )}

              {plateReadings.length > 0 && attributeDefs.some((d) => d.key === "plate_text") && (
                // Every reading on the frame, not only the ones overlapping
                // this box: matching them would mean a second copy of the
                // association threshold active-learning owns, and three
                // lines is a list a person can simply read.
                <div className="label-canvas__plate-readings" data-testid="plate-readings">
                  <span>Model read:</span>
                  {plateReadings.map((reading) => (
                    <button
                      key={reading.normalized_text}
                      onClick={() => setAttribute("plate_text", reading.normalized_text)}
                      title={`${(reading.confidence * 100).toFixed(0)}% confident`}
                    >
                      {reading.normalized_text || "(no text)"}
                    </button>
                  ))}
                </div>
              )}
            </div>
          ) : (
            <p className="label-canvas__side-empty">
              {boxes.length === 0 ? "Drag on the frame to draw a box." : "Click a box, or press ] to pick one."}
            </p>
          )}

          {/* The classes double as the colour key, and as the quickest
              way to class a box: one click, or its number. */}
          <div className="label-canvas__side-title">Classes</div>
          <p className="label-canvas__side-note">
            {selectedBox
              ? "Click to give the selected box a class."
              : validDrawClass !== null
                ? `New boxes start as ${classNameOf(validDrawClass)}.`
                : "Pick the class new boxes should start as."}
          </p>
          {classes.length > 9 && (
            <input
              type="search"
              className="label-canvas__class-filter"
              placeholder="Find a class…"
              aria-label="Find a class"
              value={classFilter}
              onChange={(e) => setClassFilter(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && shownClasses[0]) {
                  pickClass(shownClasses[0].cls.id);
                  setClassFilter("");
                  e.currentTarget.blur();
                } else if (e.key === "Escape") {
                  setClassFilter("");
                  e.currentTarget.blur();
                }
              }}
            />
          )}
          <ul className="label-canvas__classes" aria-label="Classes">
            {shownClasses.map(({ cls, position }) => {
              const count = countByClass.get(cls.id) ?? 0;
              return (
                <li key={cls.id}>
                  <button
                    className="label-canvas__class-chip"
                    data-current={selectedBox?.class_id === cls.id ? "true" : undefined}
                    data-draw={!selectedBox && validDrawClass === cls.id ? "true" : undefined}
                    onClick={() => pickClass(cls.id)}
                    title={selectedBox ? `Make the selected box ${cls.name}` : `New boxes start as ${cls.name}`}
                  >
                    <span className="label-canvas__swatch" style={{ background: colorOf(cls.id) }} />
                    <span className="label-canvas__class-name">{cls.name}</span>
                    {count > 0 && <span className="label-canvas__class-count">{count}</span>}
                    {position < 9 && <span className="kbd">{position + 1}</span>}
                  </button>
                </li>
              );
            })}
          </ul>

          <div className="label-canvas__side-title label-canvas__side-title--row">
            <span>Objects ({boxes.length})</span>
            {boxes.length > 0 && (
              <button className="label-canvas__clear" onClick={clearAll} title="Remove every box on this frame">
                Clear all
              </button>
            )}
          </div>
          {boxes.length === 0 ? (
            <p className="label-canvas__side-empty">Nothing on this frame yet.</p>
          ) : (
            <ol className="label-canvas__objects">
              {boxes.map((box, index) => {
                const plate = box.attributes?.plate_text;
                const w = Math.round(box.bbox_json[2] - box.bbox_json[0]);
                const h = Math.round(box.bbox_json[3] - box.bbox_json[1]);
                return (
                  <li key={box.id ?? `new-${index}`}>
                    <button
                      data-selected={index === selected ? "true" : undefined}
                      onClick={() => selectFromList(index)}
                      onMouseEnter={() => setHovered(index)}
                      onMouseLeave={() => setHovered(null)}
                    >
                      <span className="label-canvas__swatch" style={{ background: colorOf(box.class_id) }} />
                      <span className="label-canvas__object-name">
                        {box.class_id === null ? "No class" : classNameOf(box.class_id)}
                        {typeof plate === "string" && plate !== "" && (
                          <span className="label-canvas__object-plate">{plate}</span>
                        )}
                      </span>
                      {box.model && (
                        <span className="label-canvas__object-model" title="Still the model's - saving makes it yours">
                          {box.model.confidence === null ? "model" : box.model.confidence.toFixed(2)}
                        </span>
                      )}
                      <span className="label-canvas__object-size">
                        {w}×{h}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ol>
          )}

          <LabelShortcuts
            open={helpOpen}
            onToggle={setHelpOpen}
            canAdvance={onAdvance !== undefined}
            canStep={onStep !== undefined}
            hasNav={nav !== undefined && nav !== null}
          />
        </aside>
      </div>
    </div>
  );

  /** Size, and where the box came from - the two things worth knowing
   *  before trusting it. */
  function boxFacts(box: Box) {
    const w = Math.round(box.bbox_json[2] - box.bbox_json[0]);
    const h = Math.round(box.bbox_json[3] - box.bbox_json[1]);
    const small = Math.min(w, h) < SMALL_BOX_SIDE;
    return (
      <div className="label-canvas__facts">
        <span>
          {w} × {h} px
        </span>
        {box.model && (
          <span className="label-canvas__facts-model">
            model{box.model.confidence === null ? "" : ` ${(box.model.confidence * 100).toFixed(0)}%`}
          </span>
        )}
        {small && view.scale <= 1 && (
          <span className="label-canvas__facts-small" title="Zoom in to place its edges to the pixel">
            small - zoom in (+)
          </span>
        )}
      </div>
    );
  }
}


export default LabelCanvas;
