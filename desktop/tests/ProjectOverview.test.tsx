/**
 * The project at a glance: how far along it is, and what to do next.
 */
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../src/api";
import ProjectOverview from "../src/components/ProjectOverview";
import type { Job, Project, SourceQueue } from "../src/types";

const project: Project = {
  id: "p-1",
  name: "Gantry 7",
  created_at: "2026-09-19T00:00:00+00:00",
  class_schema_version: "atcc-v1",
  workspace_path: "/workspace/p-1",
};

function source(id: string, counts: Partial<SourceQueue>): SourceQueue {
  return {
    source_id: id,
    path_or_uri: `${id}.mp4`,
    type: "video",
    name: null,
    total: 0,
    pending: 0,
    labeled: 0,
    rejected: 0,
    skipped: 0,
    ...counts,
  };
}

const job: Job = {
  id: "j-1",
  project_id: "p-1",
  type: "detect",
  status: "running",
  progress: 0.42,
  progress_message: "Detecting frame 400 of 950",
  result_json: null,
  error_message: null,
  pid: 1,
  created_at: "2026-11-30T00:00:00+00:00",
  started_at: null,
  completed_at: null,
};

describe("ProjectOverview", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.spyOn(api, "getQueueBySource").mockResolvedValue([
      source("gate", { total: 100, labeled: 40, pending: 50, skipped: 10 }),
      source("night", { total: 20, labeled: 20 }),
    ]);
    vi.spyOn(api, "getLabelBalance").mockResolvedValue({
      classes: [
        { class_id: 1, name: "Car/Jeep/Van", box_count: 300 },
        { class_id: 2, name: "Bus 2-Axle", box_count: 6 },
      ],
      total_boxes: 310,
      unclassified_boxes: 4,
      labeled_frames: 60,
      background_frames: 2,
    });
    vi.spyOn(api, "getClassSchema").mockResolvedValue([
      { id: 1, name: "Car/Jeep/Van" },
      { id: 2, name: "Bus 2-Axle" },
    ]);
    vi.spyOn(api, "listTrainingRuns").mockResolvedValue([]);
    vi.spyOn(api, "listDatasetVersions").mockResolvedValue([]);
  });

  it("adds up the frames across every source", async () => {
    render(<ProjectOverview project={project} jobs={[job]} onLabelSource={vi.fn()} onOpen={vi.fn()} />);

    expect(await screen.findByText("50% done")).toBeInTheDocument();
    expect(screen.getByText("120")).toBeInTheDocument();
    expect(screen.getByText("310")).toBeInTheDocument();
    expect(screen.getByText("1 running")).toBeInTheDocument();
  });

  it("points at the source with the most left to label", async () => {
    const onLabelSource = vi.fn();
    render(<ProjectOverview project={project} jobs={[]} onLabelSource={onLabelSource} onOpen={vi.fn()} />);

    expect(await screen.findByText(/50 frames waiting in gate\.mp4/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /^label →$/i }));
    expect(onLabelSource).toHaveBeenCalledWith("gate");
  });

  it("says which classes are too thin to learn from, and which boxes have none", async () => {
    render(<ProjectOverview project={project} jobs={[]} onLabelSource={vi.fn()} onOpen={vi.fn()} />);

    expect(await screen.findByText(/thin classes: bus 2-axle/i)).toBeInTheDocument();
    expect(screen.getByText(/4 boxes have no class/i)).toBeInTheDocument();
  });

  it("still shows what it could read when part of it fails", async () => {
    vi.mocked(api.getLabelBalance).mockRejectedValue(new Error("down"));
    render(<ProjectOverview project={project} jobs={[]} onLabelSource={vi.fn()} onOpen={vi.fn()} />);

    expect(await screen.findByText("50% done")).toBeInTheDocument();
    expect(screen.getByText(/no boxes labelled yet/i)).toBeInTheDocument();
  });
});
