import type { ProjectClass } from "./types";

/**
 * One colour per class, so a frame of six vehicles can be read at a
 * glance instead of by squinting at six identical blue outlines.
 *
 * Picked for road footage: saturated enough to stand out on grey asphalt
 * and night frames, and spaced around the wheel so neighbouring classes
 * in the list - which are often confusable ones, like Bus 2-Axle and
 * Bus 3-Axle - do not get neighbouring colours.
 */
const PALETTE = [
  "#3b82f6",
  "#f97316",
  "#22c55e",
  "#e11d48",
  "#a855f7",
  "#eab308",
  "#06b6d4",
  "#ec4899",
  "#84cc16",
  "#6366f1",
  "#14b8a6",
  "#f43f5e",
  "#0ea5e9",
  "#d946ef",
  "#f59e0b",
  "#10b981",
  "#8b5cf6",
  "#fb7185",
  "#65a30d",
  "#0891b2",
];

/** A box nobody has given a class yet: white, so it reads as unfinished
 *  rather than as one more class. */
export const UNCLASSIFIED_COLOR = "#ffffff";

/**
 * The colour of a class, by its place in the project's list.
 *
 * By position rather than by id, so a project's first class is always
 * the same blue; ids carry gaps once classes are deleted and would make
 * two projects with the same list look different.
 */
export function classColor(classes: ProjectClass[], classId: number | null): string {
  if (classId === null) return UNCLASSIFIED_COLOR;
  const index = classes.findIndex((c) => c.id === classId);
  if (index === -1) return UNCLASSIFIED_COLOR;
  return PALETTE[index % PALETTE.length];
}
