import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../src/api";
import LabelCanvas from "../src/components/LabelCanvas";
import type { Annotation, Frame, Project } from "../src/types";

const project: Project = {
  id: "p-1",
  name: "Test",
  created_at: "2026-09-19T00:00:00+00:00",
  class_schema_version: "anpr-v1",
  workspace_path: "/workspace/p-1",
};

const frame: Frame = {
  id: "f-1",
  source_id: "s-1",
  frame_index: 12,
  timestamp_ms: 1200,
  width: 640,
  height: 480,
  status: "pending",
  selection_reason: null,
};

const classes = [
  { id: 1, name: "vehicle" },
  { id: 2, name: "number_plate" },
];

function annotation(
  bbox: [number, number, number, number],
  class_id: number | null = 1,
  extra: Partial<Annotation> = {},
): Annotation {
  return {
    id: `a-${bbox.join("-")}`,
    frame_id: "f-1",
    frame_candidate_id: null,
    source: "human",
    class_id,
    bbox_json: bbox,
    attributes: {},
    status: "accepted",
    updated_at: "2026-09-19T00:00:00+00:00",
    ...extra,
  };
}

/** Drawn at half size: a screen pixel is two frame pixels. */
function drawnAtHalfSize() {
  vi.spyOn(HTMLImageElement.prototype, "getBoundingClientRect").mockReturnValue({
    left: 0,
    top: 0,
    width: 320,
    height: 240,
    right: 320,
    bottom: 240,
    x: 0,
    y: 0,
    toJSON: () => ({}),
  });
}

function drag(target: Element, from: [number, number], to: [number, number], init: MouseEventInit = {}) {
  fireEvent.mouseDown(target, { button: 0, clientX: from[0], clientY: from[1], ...init });
  fireEvent.mouseMove(window, { clientX: to[0], clientY: to[1] });
  fireEvent.mouseUp(window, { clientX: to[0], clientY: to[1] });
}

function click(target: Element, at: [number, number]) {
  fireEvent.mouseDown(target, { button: 0, clientX: at[0], clientY: at[1] });
  fireEvent.mouseUp(window, { clientX: at[0], clientY: at[1] });
}

function key(k: string, init: KeyboardEventInit = {}) {
  fireEvent.keyDown(window, { key: k, ...init });
}

const boxes = () => screen.queryAllByTestId("label-box");
const classNames = () => screen.getAllByTestId("label-class").map((t) => t.textContent);

function geometry(rect: Element) {
  return ["x", "y", "width", "height"].map((attr) => Number(rect.getAttribute(attr)));
}

function setUp(annotations: Annotation[] = []) {
  vi.restoreAllMocks();
  drawnAtHalfSize();
  vi.spyOn(api, "getClassSchema").mockResolvedValue(classes);
  vi.spyOn(api, "getFrameAnnotations").mockResolvedValue(annotations);
  vi.spyOn(api, "getFrameSuggestions").mockResolvedValue([]);
  vi.spyOn(api, "listAttributeDefinitions").mockResolvedValue([]);
  vi.spyOn(api, "getFramePlateReadings").mockResolvedValue([]);
}

describe("LabelCanvas: a box inside a box", () => {
  beforeEach(() => setUp([annotation([100, 100, 400, 400])]));

  it("dragging inside a box that is not selected draws a new box there, not a move", async () => {
    // A plate sits inside its vehicle's box. Dragging there used to move
    // the vehicle, so a plate could not be drawn at all.
    render(<LabelCanvas project={project} frame={frame} />);
    await waitFor(() => expect(boxes()).toHaveLength(1));

    drag(boxes()[0], [100, 150], [130, 160]);

    expect(boxes()).toHaveLength(2);
    expect(geometry(boxes()[0])).toEqual([100, 100, 300, 300]);
    expect(geometry(boxes()[1])).toEqual([200, 300, 60, 20]);
  });

  it("a click on a box selects it without changing anything", async () => {
    render(<LabelCanvas project={project} frame={frame} />);
    await waitFor(() => expect(boxes()).toHaveLength(1));

    click(boxes()[0], [100, 150]);

    expect(screen.getByText(/box 1 of 1/i)).toBeInTheDocument();
    expect(screen.queryByText(/unsaved/)).not.toBeInTheDocument();
  });

  it("Shift draws even inside the selected box", async () => {
    render(<LabelCanvas project={project} frame={frame} />);
    await waitFor(() => expect(boxes()).toHaveLength(1));
    click(boxes()[0], [100, 150]);

    drag(boxes()[0], [100, 150], [130, 160], { shiftKey: true });

    expect(boxes()).toHaveLength(2);
    expect(geometry(boxes()[0])).toEqual([100, 100, 300, 300]);
  });
});

describe("LabelCanvas: undo and redo", () => {
  beforeEach(() => setUp());

  it("Ctrl+Z takes back a drawn box and Ctrl+Shift+Z puts it back", async () => {
    render(<LabelCanvas project={project} frame={frame} />);
    await screen.findByText(/0 boxes/);
    const stage = screen.getByTestId("label-stage");
    drag(stage, [10, 10], [30, 30]);
    drag(stage, [40, 10], [60, 30]);
    expect(boxes()).toHaveLength(2);

    key("z", { ctrlKey: true });
    expect(boxes()).toHaveLength(1);

    key("z", { ctrlKey: true });
    expect(boxes()).toHaveLength(0);
    // Back where the frame started: nothing is unsaved.
    expect(screen.queryByText(/unsaved/)).not.toBeInTheDocument();

    key("z", { ctrlKey: true, shiftKey: true });
    expect(boxes()).toHaveLength(1);
    expect(screen.getByText(/unsaved/)).toBeInTheDocument();
  });

  it("undoes a move as one step, and a class change", async () => {
    setUp([annotation([100, 100, 200, 200])]);
    render(<LabelCanvas project={project} frame={frame} />);
    await waitFor(() => expect(boxes()).toHaveLength(1));
    click(boxes()[0], [60, 60]);
    drag(boxes()[0], [60, 60], [80, 80]);
    key("2");
    expect(classNames()).toEqual(["number_plate"]);

    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    expect(classNames()).toEqual(["vehicle"]);
    expect(geometry(boxes()[0])).toEqual([140, 140, 100, 100]);

    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    expect(geometry(boxes()[0])).toEqual([100, 100, 100, 100]);
    expect(screen.getByRole("button", { name: "Undo" })).toBeDisabled();
  });

  it("a run of nudges is one step", async () => {
    setUp([annotation([100, 100, 200, 200])]);
    render(<LabelCanvas project={project} frame={frame} />);
    await waitFor(() => expect(boxes()).toHaveLength(1));
    click(boxes()[0], [60, 60]);
    key("ArrowRight");
    key("ArrowRight");
    key("ArrowRight");
    expect(geometry(boxes()[0])[0]).toBe(103);

    key("z", { ctrlKey: true });
    expect(geometry(boxes()[0])[0]).toBe(100);
  });
});

describe("LabelCanvas: the class a new box starts with", () => {
  beforeEach(() => setUp());

  it("is the class last given, so a row of cars needs the class once", async () => {
    render(<LabelCanvas project={project} frame={frame} />);
    await screen.findByText(/0 boxes/);
    const stage = screen.getByTestId("label-stage");
    drag(stage, [10, 10], [30, 30]);
    key("2");
    drag(stage, [40, 10], [60, 30]);

    expect(classNames()).toEqual(["number_plate", "number_plate"]);
  });

  it("can be chosen before drawing with a number key", async () => {
    render(<LabelCanvas project={project} frame={frame} />);
    await screen.findByText(/0 boxes/);
    key("1");
    expect(screen.getByText(/new boxes start as vehicle/i)).toBeInTheDocument();

    drag(screen.getByTestId("label-stage"), [10, 10], [30, 30]);
    expect(classNames()).toEqual(["vehicle"]);
  });

  it("is remembered on the next frame of the project", async () => {
    const { unmount } = render(<LabelCanvas project={project} frame={frame} />);
    await screen.findByText(/0 boxes/);
    key("2");
    unmount();

    render(<LabelCanvas project={project} frame={{ ...frame, id: "f-2" }} />);
    await screen.findByText(/0 boxes/);
    drag(screen.getByTestId("label-stage"), [10, 10], [30, 30]);
    expect(classNames()).toEqual(["number_plate"]);
  });

  it("clicking a class in the list gives it to the selected box", async () => {
    render(<LabelCanvas project={project} frame={frame} />);
    await screen.findByText(/0 boxes/);
    drag(screen.getByTestId("label-stage"), [10, 10], [30, 30]);

    const list = screen.getByRole("list", { name: "Classes" });
    fireEvent.click(within(list).getByRole("button", { name: /number_plate/ }));

    expect(classNames()).toEqual(["number_plate"]);
  });
});

describe("LabelCanvas: copy and paste", () => {
  beforeEach(() => setUp());

  it("carries boxes to the next frame, without the plate text", async () => {
    setUp([annotation([100, 100, 200, 200], 2, { attributes: { plate_text: "MH12AB1234", colour: "white" } })]);
    const { unmount } = render(<LabelCanvas project={project} frame={frame} />);
    await waitFor(() => expect(boxes()).toHaveLength(1));
    key("c", { ctrlKey: true });
    expect(screen.getByRole("status")).toHaveTextContent(/copied 1 box/i);
    unmount();

    vi.mocked(api.getFrameAnnotations).mockResolvedValue([]);
    render(<LabelCanvas project={project} frame={{ ...frame, id: "f-2" }} />);
    await screen.findByText(/0 boxes/);
    key("v", { ctrlKey: true });

    expect(boxes()).toHaveLength(1);
    expect(classNames()).toEqual(["number_plate"]);
    const save = vi.spyOn(api, "saveFrameAnnotations").mockResolvedValue([]);
    key("s");
    await waitFor(() =>
      expect(save).toHaveBeenCalledWith("f-2", [
        { id: null, class_id: 2, bbox_json: [100, 100, 200, 200], attributes: { colour: "white" } },
      ]),
    );
  });

  it("Ctrl+D duplicates the selected box beside itself", async () => {
    setUp([annotation([100, 100, 200, 200])]);
    render(<LabelCanvas project={project} frame={frame} />);
    await waitFor(() => expect(boxes()).toHaveLength(1));
    click(boxes()[0], [60, 60]);

    key("d", { ctrlKey: true });

    expect(boxes()).toHaveLength(2);
    expect(geometry(boxes()[1])).toEqual([112, 112, 100, 100]);
    expect(screen.getByText(/box 2 of 2/i)).toBeInTheDocument();
  });
});

describe("LabelCanvas: save and move on", () => {
  beforeEach(() => setUp());

  it("Enter saves, then asks for the next frame", async () => {
    const onAdvance = vi.fn();
    render(<LabelCanvas project={project} frame={frame} onAdvance={onAdvance} onStep={vi.fn()} />);
    await screen.findByText(/0 boxes/);
    drag(screen.getByTestId("label-stage"), [10, 10], [30, 30]);
    key("1");
    const save = vi.spyOn(api, "saveFrameAnnotations").mockResolvedValue([annotation([20, 20, 60, 60])]);

    key("Enter");

    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(onAdvance).toHaveBeenCalledTimes(1));
  });

  it("with nothing to save, Enter just moves on", async () => {
    setUp([annotation([100, 100, 200, 200])]);
    const onStep = vi.fn();
    const save = vi.spyOn(api, "saveFrameAnnotations");
    render(<LabelCanvas project={project} frame={frame} onAdvance={vi.fn()} onStep={onStep} />);
    await waitFor(() => expect(boxes()).toHaveLength(1));

    fireEvent.click(screen.getByRole("button", { name: /save & next/i }));

    expect(onStep).toHaveBeenCalledWith(1);
    expect(save).not.toHaveBeenCalled();
  });

  it("D and A step through the queue", async () => {
    const onStep = vi.fn();
    render(<LabelCanvas project={project} frame={frame} onStep={onStep} />);
    await screen.findByText(/0 boxes/);

    key("d");
    key("a");

    expect(onStep.mock.calls).toEqual([[1], [-1]]);
  });
});

describe("LabelCanvas: seeing the frame", () => {
  it("shows a model's score on its box and in the list, and marks it as the model's", async () => {
    setUp([annotation([100, 100, 200, 200], 1, { source: "model", confidence: 0.29 })]);
    render(<LabelCanvas project={project} frame={frame} />);
    await waitFor(() => expect(boxes()).toHaveLength(1));

    expect(boxes()[0]).toHaveAttribute("data-model", "true");
    expect(screen.getAllByText("0.29").length).toBeGreaterThanOrEqual(2);
  });

  it("lists every box, and picking one in the list selects it", async () => {
    setUp([annotation([10, 10, 50, 50]), annotation([100, 100, 200, 200], 2)]);
    render(<LabelCanvas project={project} frame={frame} />);
    await waitFor(() => expect(boxes()).toHaveLength(2));

    fireEvent.click(screen.getByRole("button", { name: /number_plate.*100×100/ }));

    expect(screen.getByText(/box 2 of 2/i)).toBeInTheDocument();
  });

  it("H hides the boxes and shows them again", async () => {
    setUp([annotation([10, 10, 50, 50])]);
    render(<LabelCanvas project={project} frame={frame} />);
    await waitFor(() => expect(boxes()).toHaveLength(1));
    const overlay = boxes()[0].closest("svg") as SVGSVGElement;

    key("h");
    expect(overlay).toHaveAttribute("data-hidden", "true");
    key("h");
    expect(overlay).not.toHaveAttribute("data-hidden");
  });

  it("Clear all removes every box, and undo brings them back", async () => {
    setUp([annotation([10, 10, 50, 50]), annotation([100, 100, 200, 200])]);
    render(<LabelCanvas project={project} frame={frame} />);
    await waitFor(() => expect(boxes()).toHaveLength(2));

    fireEvent.click(screen.getByRole("button", { name: /clear all/i }));
    expect(boxes()).toHaveLength(0);

    key("z", { ctrlKey: true });
    expect(boxes()).toHaveLength(2);
  });
});
