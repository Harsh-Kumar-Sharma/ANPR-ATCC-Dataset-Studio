import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "./api";
import { AuthProvider, useAuth, useAuthSession } from "./auth";
import ActiveLearningPanel from "./components/ActiveLearningPanel";
import DatasetPanel from "./components/DatasetPanel";
import ClassSchemaEditor from "./components/ClassSchemaEditor";
import EvaluationPanel from "./components/EvaluationPanel";
import JobIndicator from "./components/JobIndicator";
import JobsPanel from "./components/JobsPanel";
import FrameGrid from "./components/FrameGrid";
import FrameNav from "./components/FrameNav";
import LabelCanvas from "./components/LabelCanvas";
import LabelBalancePanel from "./components/LabelBalancePanel";
import LabelQueue from "./components/LabelQueue";
import StoragePanel from "./components/StoragePanel";
import TrainingPanel from "./components/TrainingPanel";
import LivePreview from "./components/LivePreview";
import LoginScreen from "./components/LoginScreen";
import MyTasks from "./components/MyTasks";
import TaskBar from "./components/TaskBar";
import TaskManager from "./components/TaskManager";
import { taskSourceName } from "./components/taskBits";
import UserMenu from "./components/UserMenu";
import ProjectOverview, { type OverviewTarget } from "./components/ProjectOverview";
import ProjectPicker from "./components/ProjectPicker";
import RtspPanel from "./components/RtspPanel";
import SchemaBanner from "./components/SchemaBanner";
import SourcePanel from "./components/SourcePanel";
import TrackBrowser from "./components/TrackBrowser";
import TrackReview from "./components/TrackReview";
import VideoPlayer from "./components/VideoPlayer";
import {
  IconArrowLeft,
  IconBox,
  IconBroadcast,
  IconChart,
  IconCheck,
  IconChevronLeft,
  IconChevronRight,
  IconFilm,
  IconFolder,
  IconHome,
  IconInbox,
} from "./Icons";
import { readPlace, writePlace } from "./location";
import { sourceLabel } from "./sourceLabel";
import { useFrameQueue } from "./useFrameQueue";
import { useJobs } from "./useJobs";
import type { Frame, LabelingTask, Project, Source, Track } from "./types";

type Tab = "overview" | "workflow" | "label" | "live" | "dataset" | "insights" | "tasks";
/** What the open module is showing: its own page, or one item in it. */
type MainView = "home" | "review" | "player" | "label";

const TABS: { id: Tab; label: string; icon: JSX.Element }[] = [
  { id: "overview", label: "Overview", icon: <IconHome /> },
  { id: "workflow", label: "Sources", icon: <IconFilm /> },
  { id: "label", label: "Label", icon: <IconCheck /> },
  { id: "live", label: "Live", icon: <IconBroadcast /> },
  { id: "dataset", label: "Dataset", icon: <IconBox /> },
  { id: "insights", label: "Insights", icon: <IconChart /> },
  { id: "tasks", label: "Tasks", icon: <IconInbox /> },
];

/** A user labels what they are given, and that is all they see. */
const USER_TABS: typeof TABS = [{ id: "tasks", label: "My tasks", icon: <IconInbox /> }];

/** Whether the module list is folded down to its icons. A preference of
 *  this machine's, like the canvas's view: kept in browser storage. */
const NAV_COLLAPSED_KEY = "anpr:nav-collapsed";

function readNavCollapsed(): boolean {
  try {
    return window.localStorage.getItem(NAV_COLLAPSED_KEY) === "1";
  } catch {
    return false;
  }
}

function writeNavCollapsed(collapsed: boolean): void {
  try {
    if (collapsed) window.localStorage.setItem(NAV_COLLAPSED_KEY, "1");
    else window.localStorage.removeItem(NAV_COLLAPSED_KEY);
  } catch {
    // Private mode or storage full: it will just not be remembered.
  }
}

function Studio() {
  const { user } = useAuth();
  const isAdmin = user?.role === "admin";
  const tabs = isAdmin ? TABS : USER_TABS;
  // An admin opens a project on its overview: how far along it is, and
  // what to do next.
  const homeTab: Tab = isAdmin ? "overview" : "tasks";
  const [project, setProject] = useState<Project | null>(null);
  const [tracks, setTracks] = useState<Track[]>([]);
  const [selectedTrackId, setSelectedTrackId] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>(homeTab);
  // The task being worked on in the Tasks module, if one is open.
  const [activeTask, setActiveTask] = useState<LabelingTask | null>(null);
  const [mainView, setMainView] = useState<MainView>("home");
  const [playerSource, setPlayerSource] = useState<Source | null>(null);
  const [liveRunId, setLiveRunId] = useState<string | null>(null);
  const [labelFrame, setLabelFrame] = useState<Frame | null>(null);
  // Which source the Label tab is narrowed to. Undefined means the app
  // has no opinion and the tab uses what it remembered; null means all
  // sources, chosen deliberately.
  const [labelSourceId, setLabelSourceId] = useState<string | null | undefined>(undefined);
  // Reported by the canvas so the queue will not walk away from
  // unsaved boxes without asking.
  const [labelDirty, setLabelDirty] = useState(false);
  // Bumped when a frame is saved so the queue's statuses catch up.
  const [queueVersion, setQueueVersion] = useState(0);
  // Bumped by the class editor so anything showing classes reloads them.
  const [classesVersion, setClassesVersion] = useState(0);
  // The module list folded to icons, for more room - most of all on
  // the labelling canvas, where every pixel of width is frame.
  const [navCollapsed, setNavCollapsed] = useState(readNavCollapsed);

  function toggleNav() {
    setNavCollapsed((collapsed) => {
      writeNavCollapsed(!collapsed);
      return !collapsed;
    });
  }
  const {
    jobs,
    activeJobs,
    error: jobsError,
    refresh: refreshJobs,
    cancel: cancelJob,
    dismiss: dismissJob,
    clearFinished: clearFinishedJobs,
  } = useJobs(isAdmin ? (project?.id ?? null) : null);

  const refreshTracks = useCallback(() => {
    // Tracks are an admin's concern; a user's labelling is frames.
    if (!project || !isAdmin) return;
    api.listTracks(project.id).then(setTracks);
  }, [project, isAdmin]);

  useEffect(refreshTracks, [refreshTracks]);

  // A selected track that is no longer in the list has been deleted -
  // by removing its source, most likely. Holding the selection would
  // leave the main pane on a track that answers 404. Safe on first
  // load: nothing is selected until a list has been shown.
  useEffect(() => {
    if (restoreTrack.current) {
      const id = restoreTrack.current;
      if (tracks.some((t) => t.id === id)) {
        restoreTrack.current = null;
        setSelectedTrackId(id);
        setMainView("review");
      }
      return;
    }
    if (selectedTrackId && !tracks.some((t) => t.id === selectedTrackId)) setSelectedTrackId(null);
  }, [tracks, selectedTrackId]);

  // A detect job finishes long after the click that started it, so the
  // track list has to react to the job going terminal rather than to
  // the request returning.
  const finishedDetectCount = jobs.filter((j) => j.type === "detect" && j.status === "succeeded").length;
  useEffect(refreshTracks, [finishedDetectCount, refreshTracks]);

  // --- staying where you were across a reload ---------------------------

  // True until the place in the URL has been put back, so the project
  // list does not flash up first.
  const [restoring, setRestoring] = useState(() => readPlace() !== null);
  const restoreTrack = useRef<string | null>(null);
  const arrivedWithPlace = useRef(readPlace() !== null);

  useEffect(() => {
    const place = readPlace();
    if (!place) return;
    let cancelled = false;
    (async () => {
      try {
        const found = await api.getProject(place.projectId);
        if (cancelled) return;
        handleSelectProject(found);
        const known = tabs.find((t) => t.id === place.tab);
        if (known) setTab(known.id);
        if (place.taskId) {
          const task = await api.getTask(place.taskId);
          if (cancelled) return;
          setActiveTask(task);
          setLabelSourceId(task.source_id);
          setTab("tasks");
        }
        if (place.frameId) {
          const frame = await api.getFrame(place.frameId);
          if (cancelled) return;
          labelFrameNow(frame);
        }
        if (place.trackId) restoreTrack.current = place.trackId;
        if (place.watchSourceId) {
          const sources = await api.listSources(found.id);
          const source = sources.find((x) => x.id === place.watchSourceId);
          if (!cancelled && source) watchSource(source);
        }
      } catch {
        // Gone, or not yours any more: start from what is still there.
      } finally {
        if (!cancelled) setRestoring(false);
      }
    })();
    return () => {
      cancelled = true;
    };
    // Once, on arrival.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // And keep the URL describing where the user is now.
  useEffect(() => {
    if (restoring) return;
    if (!project) {
      writePlace(null);
      return;
    }
    const workflow = tab === "workflow";
    const labelTab = tab === "label" || (tab === "tasks" && activeTask !== null);
    writePlace({
      projectId: project.id,
      tab,
      taskId: tab === "tasks" ? activeTask?.id : undefined,
      frameId: labelTab && mainView === "label" ? labelFrame?.id : undefined,
      trackId: workflow && mainView === "review" ? (selectedTrackId ?? undefined) : undefined,
      watchSourceId: workflow && mainView === "player" ? playerSource?.id : undefined,
    });
  }, [restoring, project, tab, activeTask, mainView, labelFrame, selectedTrackId, playerSource]);

  function handleSelectProject(p: Project | null) {
    setProject(p);
    setTracks([]);
    setSelectedTrackId(null);
    setTab(homeTab);
    setMainView("home");
    setActiveTask(null);
    setPlayerSource(null);
    setLiveRunId(null);
    setLabelFrame(null);
    setLabelSourceId(undefined);
  }

  function handleReviewed(updated: Track) {
    setTracks((prev) => prev.map((t) => (t.id === updated.id ? updated : t)));
  }

  function selectTrack(track: Track) {
    setSelectedTrackId(track.id);
    setMainView("review");
    setTab("workflow");
  }

  /** Clicking a source's name goes to its frames, and only its
   *  frames. The open frame is cleared: it probably belongs to a
   *  different clip, and leaving it on screen contradicts the list. */
  function labelSource(source: Pick<Source, "id">) {
    setLabelSourceId(source.id);
    setLabelFrame(null);
    setLabelDirty(false);
    setTab("label");
    setMainView("home");
  }

  /** A source was removed, taking its tracks and frames with it.
   *
   *  Everything showing them has to be told: the track list was left
   *  holding six rows that no longer existed, and clicking one
   *  answered "Track not found". */
  function handleSourceRemoved(sourceId: string) {
    refreshTracks();
    refreshJobs();
    setQueueVersion((v) => v + 1);
    if (playerSource?.id === sourceId) {
      setPlayerSource(null);
      setMainView("home");
    }
    if (labelFrame?.source_id === sourceId) {
      setLabelFrame(null);
      setLabelDirty(false);
      setMainView("home");
    }
    if (labelSourceId === sourceId) setLabelSourceId(undefined);
  }

  function watchSource(source: Source) {
    setPlayerSource(source);
    setMainView("player");
  }

  // Held here rather than in the queue panel: the Previous/Next under
  // the canvas walks the same list, and two copies would be two lists
  // disagreeing about which frame comes next.
  const frameQueue = useFrameQueue({
    project: isAdmin || activeTask ? project : null,
    selectedFrameId: labelFrame?.id ?? null,
    dirty: labelDirty,
    refreshKey: queueVersion,
    sourceId: labelSourceId,
    onSelect: (frame) => labelFrameNow(frame),
    onSourceChange: setLabelSourceId,
    resume: !arrivedWithPlace.current,
  });

  function labelFrameNow(frame: Frame) {
    setLabelFrame(frame);
    setLabelDirty(false);
    setMainView("label");
  }

  /** Open a frame the user picked somewhere other than the queue - the
   *  disagreement list, for one, whose canvas-drawn entries have a frame
   *  and no track. The frame is fetched rather than looked up locally
   *  because nothing outside the Label tab holds the queue. */
  async function selectFrameById(frameId: string) {
    // Deliberately lets the failure through. The app has no toast, so
    // the panel the user clicked from is the only place that can say
    // anything - and a button that silently does nothing is worse than
    // one that says why.
    const frame = await api.getFrame(frameId);
    setTab("label");
    labelFrameNow(frame);
  }

  /** A frame was skipped or deleted: carry on with the next one, in
   *  the same place, rather than dropping back to the contact sheet. */
  function moveOnFromFrame() {
    const list = frameQueue.frames;
    const at = list.findIndex((f) => f.id === labelFrame?.id);
    const next = at === -1 ? undefined : (list[at + 1] ?? list[at - 1]);
    setLabelDirty(false);
    if (next) labelFrameNow(next);
    else setLabelFrame(null);
    setQueueVersion((v) => v + 1);
  }

  /** Open a task's frames: the label workspace, narrowed to its source. */
  function openTask(task: LabelingTask) {
    setActiveTask(task);
    setLabelSourceId(task.source_id);
    setLabelFrame(null);
    setLabelDirty(false);
    setTab("tasks");
    setMainView("home");
    // Starting is also recorded when the first frame is opened; this
    // makes "Start" itself count. A failure here is not worth a message.
    api.startTask(task.id).then(setActiveTask).catch(() => undefined);
  }

  function closeTask() {
    setActiveTask(null);
    setLabelFrame(null);
    setLabelDirty(false);
    setMainView("home");
  }

  function showLivePreview(runId: string) {
    setLiveRunId(runId);
  }

  function handleNavigateTrack(direction: 1 | -1) {
    if (tracks.length === 0) return;
    const currentIndex = tracks.findIndex((t) => t.id === selectedTrackId);
    const nextIndex = currentIndex + direction;
    if (nextIndex >= 0 && nextIndex < tracks.length) {
      setSelectedTrackId(tracks[nextIndex].id);
    }
  }

  if (restoring) {
    return (
      <div className="app-shell">
        <AppHeader />
        <div className="app-shell__body app-shell__body--picker" aria-busy="true" />
      </div>
    );
  }

  if (!project) {
    return (
      <div className="app-shell">
        <SchemaBanner />
        <AppHeader />
        <div className="app-shell__body app-shell__body--picker">
          <ProjectPicker onSelect={handleSelectProject} canManage={isAdmin} />
        </div>
      </div>
    );
  }

  const selectedTrack = tracks.find((t) => t.id === selectedTrackId) ?? null;
  const moduleInfo = tabs.find((t) => t.id === tab) ?? tabs[0];

  /** A step into one item of a module, with the way back out. */
  function crumb(label: string, onBack: () => void) {
    return (
      <div className="module-crumb">
        <button className="back-link" onClick={onBack}>
          <IconArrowLeft /> {moduleInfo.label}
        </button>
        <span className="module-crumb__sep">/</span>
        <span className="module-crumb__here">{label}</span>
      </div>
    );
  }

  /**
   * Labelling: the queue beside the contact sheet, or one frame on the
   * canvas. The Label module shows it for the whole project; an open
   * task shows the same thing narrowed to the task's source, with the
   * task's progress and hand-in above it.
   */
  function labelWorkspace(task: LabelingTask | null): JSX.Element {
    if (!project) return <></>;
    const taskName = task ? taskSourceName(task) : null;
    const trail = (
      <div className="module-crumb">
        <button className="back-link" onClick={task ? closeTask : () => setMainView("home")}>
          <IconArrowLeft /> {moduleInfo.label}
        </button>
        {taskName && (
          <>
            <span className="module-crumb__sep">/</span>
            {mainView === "label" && labelFrame ? (
              <button className="back-link module-crumb__step" onClick={() => setMainView("home")}>
                {taskName}
              </button>
            ) : (
              <span className="module-crumb__here">{taskName}</span>
            )}
          </>
        )}
        {mainView === "label" && labelFrame && (
          <>
            <span className="module-crumb__sep">/</span>
            <span className="module-crumb__here">Frame {labelFrame.frame_index}</span>
          </>
        )}
      </div>
    );
    const taskBar = task && (
      <TaskBar task={task} refreshKey={queueVersion} onChanged={setActiveTask} />
    );

    if (mainView === "label" && labelFrame) {
      return (
        <div className="label-screen">
          {trail}
          {taskBar}
          <LabelCanvas
            key={labelFrame.id}
            project={project}
            frame={labelFrame}
            classesVersion={classesVersion}
            onSaved={() => setQueueVersion((v) => v + 1)}
            onDirtyChange={setLabelDirty}
            onRejected={moveOnFromFrame}
            onDeleted={moveOnFromFrame}
            onStep={(by) => frameQueue.step(by, "canvas")}
            onAdvance={() => frameQueue.step(1, "canvas", true)}
            nav={<FrameNav queue={frameQueue} onShowGrid={() => setMainView("home")} compact />}
          />
        </div>
      );
    }

    const body = (
      <div className="module-grid module-grid--label">
        <section className="card module-card">
          <LabelQueue
            queue={frameQueue}
            selectedFrameId={labelFrame?.id ?? null}
            project={project}
            lockSource={task !== null}
          />
        </section>
        <section className="card module-card">
          <FrameGrid
            frames={frameQueue.frames}
            selectedFrameId={labelFrame?.id ?? null}
            onOpen={(frame) => frameQueue.open(frame)}
          />
        </section>
      </div>
    );

    if (task) {
      return (
        <>
          {trail}
          {taskBar}
          {body}
        </>
      );
    }
    return (
      <ModulePage title="Label" subtitle="Pick a frame and draw the boxes. Your place is remembered.">
        {body}
      </ModulePage>
    );
  }

  // The canvas is open: the screen holds still and the frame fits it.
  const labelling = (tab === "label" || (tab === "tasks" && activeTask !== null)) && mainView === "label" && labelFrame !== null;

  let page: JSX.Element;
  if (tab === "workflow" && mainView === "player" && playerSource) {
    page = (
      <>
        {crumb(sourceLabel(playerSource), () => setMainView("home"))}
        <VideoPlayer
          key={playerSource.id}
          project={project}
          source={playerSource}
          tracks={tracks}
          onSelectTrack={selectTrack}
          onClose={() => setMainView("home")}
        />
      </>
    );
  } else if (tab === "workflow" && mainView === "review" && selectedTrack) {
    page = (
      <>
        {crumb(`Track ${selectedTrack.tracker_track_id}`, () => setMainView("home"))}
        <TrackReview
          key={selectedTrack.id}
          project={project}
          track={selectedTrack}
          onReviewed={handleReviewed}
          onNavigateTrack={handleNavigateTrack}
          classesVersion={classesVersion}
        />
      </>
    );
  } else if (tab === "workflow") {
    page = (
      <ModulePage title="Sources" subtitle="Bring in footage, run detection and review what it found.">
        <div className="module-grid module-grid--sources">
          <section className="card module-card">
            <SourcePanel
              project={project}
              onProcessed={refreshJobs}
              onWatch={watchSource}
              onLabel={labelSource}
              onRemoved={handleSourceRemoved}
            />
          </section>
          <div className="module-stack">
            <section className="card module-card">
              <JobsPanel
                jobs={jobs}
                error={jobsError}
                onCancel={cancelJob}
                onDismiss={dismissJob}
                onClearFinished={clearFinishedJobs}
              />
            </section>
            <section className="card module-card">
              <TrackBrowser
                tracks={tracks}
                selectedTrackId={selectedTrackId}
                onSelect={selectTrack}
                project={project}
                onSwept={() => {
                  refreshTracks();
                  setQueueVersion((v) => v + 1);
                }}
              />
            </section>
          </div>
        </div>
      </ModulePage>
    );
  } else if (tab === "tasks" && activeTask) {
    page = labelWorkspace(activeTask);
  } else if (tab === "tasks") {
    page = (
      <ModulePage
        title={isAdmin ? "Tasks" : "My tasks"}
        subtitle={
          isAdmin
            ? "Give each source's frames to someone to label, and review what they hand in."
            : "The labelling given to you. Open one to start; submit it when every frame is done."
        }
      >
        {isAdmin ? (
          <section className="card module-card">
            <TaskManager project={project} onOpen={openTask} />
          </section>
        ) : (
          <MyTasks project={project} onOpen={openTask} />
        )}
      </ModulePage>
    );
  } else if (tab === "label") {
    page = labelWorkspace(null);
  } else if (tab === "live") {
    page = (
      <ModulePage title="Live" subtitle="Watch an RTSP camera with detection, and keep what it sees.">
        <div className="module-grid module-grid--live">
          <section className="card module-card">
            <RtspPanel project={project} onSessionEnded={refreshTracks} onShowPreview={showLivePreview} />
          </section>
          <section className="card module-card">
            {liveRunId ? (
              <LivePreview key={liveRunId} runId={liveRunId} onClose={() => setLiveRunId(null)} />
            ) : (
              <p className="module-empty">
                <IconBroadcast /> The live preview appears here once a capture starts.
              </p>
            )}
          </section>
        </div>
      </ModulePage>
    );
  } else if (tab === "overview") {
    page = (
      <ModulePage title={project.name} subtitle="Where this project stands, and what to do next.">
        <ProjectOverview
          project={project}
          jobs={jobs}
          refreshKey={queueVersion}
          onLabelSource={(sourceId) => labelSource({ id: sourceId })}
          onOpen={(target: OverviewTarget) => {
            setTab(target);
            setMainView("home");
          }}
        />
      </ModulePage>
    );
  } else if (tab === "dataset") {
    page = (
      <ModulePage title="Dataset" subtitle="Export versions, train models, and manage classes and disk.">
        <div className="module-grid module-grid--cards">
          <section className="card module-card">
            <DatasetPanel project={project} />
          </section>
          <section className="card module-card">
            <TrainingPanel project={project} jobs={jobs} refreshKey={queueVersion} />
          </section>
          <section className="card module-card">
            <ClassSchemaEditor project={project} onClassesChanged={() => setClassesVersion((v) => v + 1)} />
          </section>
          <section className="card module-card">
            <StoragePanel project={project} refreshKey={queueVersion} />
          </section>
        </div>
      </ModulePage>
    );
  } else {
    page = (
      <ModulePage title="Insights" subtitle="How the labels balance, how the model did, and what to look at next.">
        <div className="module-grid module-grid--cards">
          <section className="card module-card">
            <LabelBalancePanel project={project} refreshKey={queueVersion} />
          </section>
          <section className="card module-card">
            <EvaluationPanel tracks={tracks} />
          </section>
          <section className="card module-card">
            <ActiveLearningPanel
              project={project}
              tracks={tracks}
              onSelectTrack={selectTrack}
              onSelectFrame={selectFrameById}
            />
          </section>
        </div>
      </ModulePage>
    );
  }

  return (
    <div className="app-shell">
      {/* Above everything: a database behind the code breaks
          whichever panel happens to use the newest table, and the
          message there cannot explain why. */}
      <SchemaBanner onUpgraded={() => setQueueVersion((v) => v + 1)} />
      <AppHeader project={project} onProjects={() => handleSelectProject(null)} />
      <div className="app-shell__body">
        <aside className={`sidebar${navCollapsed ? " sidebar--collapsed" : ""}`}>
          <nav className="module-nav" aria-label="Modules">
            {tabs.map((t) => (
              <button
                key={t.id}
                className={tab === t.id ? "selected" : ""}
                aria-current={tab === t.id ? "page" : undefined}
                title={navCollapsed ? t.label : undefined}
                aria-label={t.label}
                onClick={() => {
                  // Clicking the open module again goes back to its list.
                  if (t.id === "tasks" && tab === "tasks") closeTask();
                  setTab(t.id);
                }}
              >
                {t.icon}
                <span>{t.label}</span>
              </button>
            ))}
          </nav>
          <button
            className="sidebar__fold"
            onClick={toggleNav}
            aria-label={navCollapsed ? "Expand the module list" : "Collapse the module list"}
            title={navCollapsed ? "Expand" : "Collapse to icons"}
          >
            {navCollapsed ? <IconChevronRight /> : <IconChevronLeft />}
            {!navCollapsed && <span>Collapse</span>}
          </button>
        </aside>
        <main className={`main-panel${labelling ? " main-panel--fixed" : ""}`}>
          <JobIndicator activeJobs={activeJobs} />
          <div className={`main-panel__page${labelling ? " main-panel__page--fill" : ""}`}>{page}</div>
        </main>
      </div>
    </div>
  );
}

function ModulePage({ title, subtitle, children }: { title: string; subtitle: string; children: React.ReactNode }) {
  return (
    <div className="module-page">
      <div className="module-page__head">
        <h1>{title}</h1>
        <p>{subtitle}</p>
      </div>
      {children}
    </div>
  );
}

/** The bar across the top: where you are, and who you are. */
function AppHeader({ project, onProjects }: { project?: Project; onProjects?: () => void }) {
  return (
    <header className="app-header">
      <div className="app-header__left">
        <span className="brand-icon brand-icon--sm" aria-hidden="true">
          <IconFolder />
        </span>
        <span className="app-header__brand">ANPR + ATCC Dataset Studio</span>
        {project && onProjects && (
          <span className="app-header__trail">
            <span className="app-header__sep">/</span>
            <button className="app-header__link" onClick={onProjects} title="Back to all projects">
              Projects
            </button>
            <span className="app-header__sep">/</span>
            <span className="app-header__project" title={project.name}>
              {project.name}
            </span>
          </span>
        )}
      </div>
      <UserMenu />
    </header>
  );
}

/**
 * Sign in first; then the studio, starting from choosing a project.
 *
 * The studio is keyed by who is signed in, so signing out and in as
 * someone else starts them from the project list rather than inside
 * whatever the last person had open.
 */
function App() {
  const auth = useAuthSession();
  const [schemaVersion, setSchemaVersion] = useState(0);

  let screen: JSX.Element;
  if (auth.checking) {
    screen = <div className="auth-screen" aria-busy="true" />;
  } else if (!auth.user) {
    screen = (
      <>
        <SchemaBanner onUpgraded={() => setSchemaVersion((v) => v + 1)} />
        <LoginScreen schemaVersion={schemaVersion} />
      </>
    );
  } else {
    screen = <Studio key={auth.user.id} />;
  }

  return <AuthProvider value={auth}>{screen}</AuthProvider>;
}

export default App;
