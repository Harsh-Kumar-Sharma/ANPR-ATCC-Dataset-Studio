import { useEffect, useState } from "react";
import { api } from "../api";
import { classColor } from "../classColors";
import { IconAlert, IconBox, IconChart, IconCheck, IconFilm } from "../Icons";
import { sourceLabel } from "../sourceLabel";
import type { DatasetVersion, Job, LabelBalance, Project, ProjectClass, SourceQueue, TrainingRun } from "../types";

/** The modules the overview can send someone to. */
export type OverviewTarget = "workflow" | "label" | "dataset" | "insights";

interface Props {
  project: Project;
  jobs: Job[];
  /** Bumped when labelling changes, so the numbers catch up. */
  refreshKey?: number;
  /** Label one source's frames - the Label module, narrowed to it. */
  onLabelSource: (sourceId: string) => void;
  onOpen: (target: OverviewTarget) => void;
}

/** Everything the page reads, each part allowed to fail on its own: a
 *  missing training list must not blank the labelling numbers. */
interface Snapshot {
  sources: SourceQueue[] | null;
  balance: LabelBalance | null;
  classes: ProjectClass[];
  runs: TrainingRun[] | null;
  versions: DatasetVersion[] | null;
}

const EMPTY: Snapshot = { sources: null, balance: null, classes: [], runs: null, versions: null };

/** A class with less than this share of the biggest one is called thin:
 *  a detector learns little from a class it has seen a handful of times. */
const THIN_SHARE = 0.1;

function percent(part: number, whole: number): number {
  return whole > 0 ? Math.round((part / whole) * 100) : 0;
}

function ago(iso: string): string {
  const seconds = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
  if (seconds < 60) return "just now";
  if (seconds < 3600) return `${Math.floor(seconds / 60)} min ago`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)} h ago`;
  return `${Math.floor(seconds / 86400)} d ago`;
}

const JOB_NAMES: Record<string, string> = {
  detect: "Detection",
  select: "Frame selection",
  train: "Training",
  export: "Export",
  preannotate: "Pre-annotation",
};

/**
 * The project at a glance, and what to do next.
 *
 * Every number here already existed, spread over four modules: frames
 * per source under Label, boxes per class under Insights, models under
 * Dataset, jobs under Sources. Opening a project meant visiting all four
 * to answer "how far along is this?". This is that answer on one page,
 * with each part linking to where the work is done.
 */
function ProjectOverview({ project, jobs, refreshKey = 0, onLabelSource, onOpen }: Props) {
  const [data, setData] = useState<Snapshot>(EMPTY);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    let cancelled = false;
    const quietly = <T,>(promise: Promise<T>) => promise.catch(() => null);
    Promise.all([
      quietly(api.getQueueBySource(project.id)),
      quietly(api.getLabelBalance(project.id)),
      quietly(api.getClassSchema(project.id)),
      quietly(api.listTrainingRuns(project.id)),
      quietly(api.listDatasetVersions(project.id)),
    ]).then(([sources, balance, classes, runs, versions]) => {
      if (cancelled) return;
      setData({ sources, balance, classes: classes ?? [], runs, versions });
      setLoaded(true);
    });
    return () => {
      cancelled = true;
    };
  }, [project.id, refreshKey]);

  const sources = data.sources ?? [];
  const totals = sources.reduce(
    (sum, s) => ({
      total: sum.total + s.total,
      labeled: sum.labeled + s.labeled,
      pending: sum.pending + s.pending,
      aside: sum.aside + s.rejected + s.skipped,
    }),
    { total: 0, labeled: 0, pending: 0, aside: 0 },
  );
  const finishedRuns = (data.runs ?? []).filter((r) => r.status === "completed" && r.best_map50 !== null);
  const bestRun = finishedRuns.reduce<TrainingRun | null>(
    (best, run) => (best === null || (run.best_map50 ?? 0) > (best.best_map50 ?? 0) ? run : best),
    null,
  );
  const runningJobs = jobs.filter((j) => j.status === "running" || j.status === "pending");
  const recentJobs = [...jobs].sort((a, b) => b.created_at.localeCompare(a.created_at)).slice(0, 6);

  const classRows = (data.balance?.classes ?? []).filter((c) => c.box_count > 0);
  const biggest = classRows.reduce((max, c) => Math.max(max, c.box_count), 0);

  const steps = nextSteps();

  /** What would move this project forward, most urgent first. */
  function nextSteps(): { text: string; action: string; go: () => void }[] {
    if (!loaded) return [];
    const list: { text: string; action: string; go: () => void }[] = [];
    if (sources.length === 0) {
      list.push({
        text: "No footage yet. Import a video, a camera, or a dataset exported by production.",
        action: "Import",
        go: () => onOpen("workflow"),
      });
      return list;
    }
    if (totals.total === 0) {
      list.push({
        text: "Sources are in, but no frames have been picked to label. Run detection on a source.",
        action: "Run detection",
        go: () => onOpen("workflow"),
      });
    }
    const unclassified = data.balance?.unclassified_boxes ?? 0;
    if (unclassified > 0) {
      list.push({
        text: `${unclassified} box${unclassified === 1 ? " has" : "es have"} no class. They cannot be trained on.`,
        action: "Fix",
        go: () => onOpen("insights"),
      });
    }
    const busiest = [...sources].sort((a, b) => b.pending - a.pending)[0];
    if (busiest && busiest.pending > 0) {
      list.push({
        text: `${busiest.pending} frame${busiest.pending === 1 ? "" : "s"} waiting in ${sourceLabel({
          type: busiest.type,
          path_or_uri: busiest.path_or_uri,
          name: busiest.name,
        })}.`,
        action: "Label",
        go: () => onLabelSource(busiest.source_id),
      });
    }
    const thin = classRows.filter((c) => c.box_count < biggest * THIN_SHARE);
    if (thin.length > 0) {
      list.push({
        text: `Thin classes: ${thin
          .slice(0, 3)
          .map((c) => c.name)
          .join(", ")}${thin.length > 3 ? "…" : ""}. A model learns little from a handful of examples.`,
        action: "See balance",
        go: () => onOpen("insights"),
      });
    }
    if (totals.labeled > 0 && (data.versions ?? []).length === 0) {
      list.push({
        text: `${totals.labeled} labelled frame${totals.labeled === 1 ? "" : "s"} and no dataset version yet. Export one to train on.`,
        action: "Export",
        go: () => onOpen("dataset"),
      });
    } else if ((data.versions ?? []).length > 0 && (data.runs ?? []).length === 0) {
      list.push({
        text: "A dataset version is ready and nothing has been trained on it.",
        action: "Train",
        go: () => onOpen("dataset"),
      });
    }
    return list.slice(0, 4);
  }

  return (
    <div className="overview">
      <div className="overview__tiles">
        <Tile label="Frames" value={totals.total} note={`${sources.length} source${sources.length === 1 ? "" : "s"}`} />
        <Tile
          label="Labelled"
          value={totals.labeled}
          note={`${percent(totals.labeled, totals.total)}% done`}
          meter={totals.total > 0 ? totals.labeled / totals.total : 0}
          tone="success"
        />
        <Tile label="To label" value={totals.pending} note="waiting in the queue" tone={totals.pending > 0 ? "accent" : undefined} />
        <Tile label="Set aside" value={totals.aside} note="skipped or rejected" />
        <Tile
          label="Boxes"
          value={data.balance?.total_boxes ?? 0}
          note={`${classRows.length} class${classRows.length === 1 ? "" : "es"} used`}
        />
        <Tile
          label="Best model"
          value={bestRun ? `${((bestRun.best_map50 ?? 0) * 100).toFixed(1)}` : "–"}
          unit={bestRun ? "mAP50" : undefined}
          note={bestRun ? (bestRun.output_model_id ?? bestRun.base_model_id) : "nothing trained yet"}
        />
      </div>

      <div className="overview__grid">
        <section className="card overview__card overview__card--wide">
          <div className="overview__card-head">
            <h2>
              <IconFilm /> Labelling by source
            </h2>
            <button className="btn-ghost" onClick={() => onOpen("workflow")}>
              Manage sources
            </button>
          </div>
          {!loaded ? (
            <p className="overview__empty">Loading…</p>
          ) : sources.length === 0 ? (
            <p className="overview__empty">No sources yet.</p>
          ) : (
            <ul className="overview__sources">
              {sources.map((s) => {
                const aside = s.rejected + s.skipped;
                const name = sourceLabel({ type: s.type, path_or_uri: s.path_or_uri, name: s.name });
                return (
                  <li key={s.source_id}>
                    <div className="overview__source-name">
                      <span title={name}>{name}</span>
                      <span className="overview__source-type">{s.type}</span>
                    </div>
                    <div
                      className="overview__stack"
                      role="img"
                      aria-label={`${s.labeled} labelled, ${s.pending} to label, ${aside} set aside of ${s.total}`}
                    >
                      <span className="overview__stack-done" style={{ flexGrow: s.labeled }} />
                      <span className="overview__stack-aside" style={{ flexGrow: aside }} />
                      <span className="overview__stack-todo" style={{ flexGrow: s.pending }} />
                    </div>
                    <span className="overview__source-count">
                      {s.labeled}/{s.total}
                      <small>{percent(s.labeled, s.total)}%</small>
                    </span>
                    <button
                      className={s.pending > 0 ? "btn-primary" : ""}
                      onClick={() => onLabelSource(s.source_id)}
                      disabled={s.total === 0}
                    >
                      {s.pending > 0 ? "Label" : "Review"}
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
          {sources.length > 0 && (
            <div className="overview__legend">
              <span>
                <i className="overview__stack-done" /> labelled
              </span>
              <span>
                <i className="overview__stack-todo" /> to label
              </span>
              <span>
                <i className="overview__stack-aside" /> set aside
              </span>
            </div>
          )}
        </section>

        <section className="card overview__card">
          <div className="overview__card-head">
            <h2>
              <IconCheck /> Next steps
            </h2>
          </div>
          {!loaded ? (
            <p className="overview__empty">Loading…</p>
          ) : steps.length === 0 ? (
            <p className="overview__empty">Nothing pressing. Every frame is labelled and a model is trained.</p>
          ) : (
            <ol className="overview__steps">
              {steps.map((step) => (
                <li key={step.text}>
                  <p>{step.text}</p>
                  <button onClick={step.go}>{step.action} &rarr;</button>
                </li>
              ))}
            </ol>
          )}
        </section>

        <section className="card overview__card overview__card--wide">
          <div className="overview__card-head">
            <h2>
              <IconChart /> Class balance
            </h2>
            <button className="btn-ghost" onClick={() => onOpen("insights")}>
              Insights
            </button>
          </div>
          {classRows.length === 0 ? (
            <p className="overview__empty">No boxes labelled yet.</p>
          ) : (
            <ul className="overview__classes">
              {[...classRows]
                .sort((a, b) => b.box_count - a.box_count)
                .map((c) => (
                  <li key={c.class_id} data-thin={c.box_count < biggest * THIN_SHARE ? "true" : undefined}>
                    <span className="overview__class-name" title={c.name}>
                      <i style={{ background: classColor(data.classes, c.class_id) }} />
                      {c.name}
                    </span>
                    <span className="overview__class-bar">
                      <span
                        style={{
                          width: `${Math.max(2, (c.box_count / biggest) * 100)}%`,
                          background: classColor(data.classes, c.class_id),
                        }}
                      />
                    </span>
                    <span className="overview__class-count">{c.box_count}</span>
                  </li>
                ))}
            </ul>
          )}
          {(data.balance?.unclassified_boxes ?? 0) > 0 && (
            <p className="overview__warning">
              <IconAlert /> {data.balance?.unclassified_boxes} box(es) without a class
            </p>
          )}
        </section>

        <section className="card overview__card">
          <div className="overview__card-head">
            <h2>
              <IconBox /> Recent jobs
            </h2>
            {runningJobs.length > 0 && <span className="overview__live">{runningJobs.length} running</span>}
          </div>
          {recentJobs.length === 0 ? (
            <p className="overview__empty">No jobs have run in this project.</p>
          ) : (
            <ul className="overview__jobs">
              {recentJobs.map((job) => (
                <li key={job.id}>
                  <span className={`overview__job-dot overview__job-dot--${job.status}`} />
                  <span className="overview__job-name">
                    {JOB_NAMES[job.type] ?? job.type}
                    <small>{job.progress_message ?? job.error_message ?? job.status}</small>
                  </span>
                  <span className="overview__job-when">
                    {job.status === "running" ? `${Math.round(job.progress * 100)}%` : ago(job.created_at)}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </div>
  );
}

function Tile({
  label,
  value,
  unit,
  note,
  meter,
  tone,
}: {
  label: string;
  value: number | string;
  unit?: string;
  note: string;
  meter?: number;
  tone?: "success" | "accent";
}) {
  return (
    <div className="overview__tile" data-tone={tone}>
      <span className="overview__tile-label">{label}</span>
      <span className="overview__tile-value">
        {typeof value === "number" ? value.toLocaleString() : value}
        {unit && <small>{unit}</small>}
      </span>
      {meter !== undefined && (
        <span className="overview__tile-meter" aria-hidden="true">
          <span style={{ width: `${Math.min(100, meter * 100)}%` }} />
        </span>
      )}
      <span className="overview__tile-note" title={note}>
        {note}
      </span>
    </div>
  );
}

export default ProjectOverview;
