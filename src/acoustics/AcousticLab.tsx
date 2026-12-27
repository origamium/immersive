import { useCallback, useEffect, useRef, useState } from "react";
import { AlignPanel } from "./AlignPanel";
import { AnalysisPanel } from "./AnalysisPanel";
import { type Level, microphoneInputs } from "./capture";
import { initialContext, restoredContext } from "./defaults";
import { HistoryPanel } from "./HistoryPanel";
import { LivePanel } from "./LivePanel";
import {
  initialSetup,
  type Job,
  type Lab,
  type RunState,
  type Setup,
  type Tab,
  type TuningState,
  tabs,
} from "./lab";
import {
  getLocal,
  localCaptures,
  localExperiments,
  localObservations,
  localResults,
  putLocal,
  recoverCaptures,
} from "./local";
import { MeasurePanel } from "./MeasurePanel";
import { messageOf } from "./measurement";
import { microphoneQuality } from "./microphones";
import { hasNative, type LinkEndpoint, native } from "./native";
import { receiverPlaying } from "./receiver";
import { SettingsPanel } from "./SettingsPanel";
import type { MeasurementContext } from "./types";
import { Alert, Signal } from "./ui";
import "./acoustics.css";

const panels = {
  測定: MeasurePanel,
  解析: AnalysisPanel,
  調整: AlignPanel,
  ライブ: LivePanel,
  履歴: HistoryPanel,
  設定: SettingsPanel,
};
const newestFirst = <T extends { createdAt: string }>(list: T[]) =>
  list.sort((a, b) => b.createdAt.localeCompare(a.createdAt));

type Stored = Pick<
  Lab,
  "results" | "captures" | "experiments" | "observations"
>;
type Devices = Pick<Lab, "endpoints" | "inputs" | "receiver">;

export function AcousticLab() {
  const [tab, setTab] = useState<Tab>("測定"),
    [loaded, setLoaded] = useState(false),
    [context, setContext] = useState(initialContext),
    [setup, setSetup] = useState(initialSetup),
    [selected, setSelected] = useState(""),
    [job, setJob] = useState<Job | null>(null),
    [problem, setProblem] = useState("");
  const [stored, setStored] = useState<Stored>({
      results: [],
      captures: [],
      experiments: [],
      observations: [],
    }),
    [devices, setDevices] = useState<Devices>({
      endpoints: [],
      inputs: [],
      receiver: null,
    });
  const [live] = useState(() => ({
    run: new Signal<RunState>({ results: [] }),
    tuning: new Signal<TuningState | null>(null),
    level: new Signal<Level>({ peakDBFS: -160, rmsDBFS: -160 }),
  }));
  const running = useRef<AbortController>(null),
    following = useRef<() => void>(null);

  const reload = useCallback(async () => {
    const [results, captures, experiments, observations] = await Promise.all([
      localResults(),
      localCaptures(),
      localExperiments(),
      localObservations(),
    ]);
    setStored({
      results: newestFirst(results.map(microphoneQuality)),
      captures: newestFirst(captures),
      experiments,
      observations: newestFirst(observations),
    });
  }, []);
  useEffect(() => {
    void (async () => {
      const [savedContext, savedSetup] = await Promise.all([
        getLocal<MeasurementContext>("settings", "context"),
        getLocal<Setup>("settings", "setup"),
      ]);
      if (savedContext) setContext(restoredContext(savedContext));
      if (savedSetup) setSetup({ ...initialSetup, ...savedSetup });
      await recoverCaptures();
      await reload();
      setLoaded(true);
    })().catch((error) => setProblem(messageOf(error)));
    return () => running.current?.abort();
  }, [reload]);
  useEffect(() => {
    if (!loaded) return;
    Promise.all([
      putLocal("settings", "context", context),
      putLocal("settings", "setup", setup),
    ]).catch((error) => setProblem(messageOf(error)));
  }, [context, setup, loaded]);

  // Devices come and go while the screen is open. During a job they are left alone.
  useEffect(() => {
    if (!hasNative() || job) return;
    let current = true;
    const look = async () => {
      if (document.visibilityState !== "visible") return;
      const [endpoints, inputs, receiver] = await Promise.all([
        native<LinkEndpoint[]>("link.endpoints"),
        microphoneInputs(),
        receiverPlaying().catch(() => null),
      ]);
      if (current) setDevices({ endpoints, inputs, receiver });
    };
    const attempt = () => void look().catch(() => {});
    attempt();
    const timer = setInterval(attempt, 5000);
    document.addEventListener("visibilitychange", attempt);
    return () => {
      current = false;
      clearInterval(timer);
      document.removeEventListener("visibilitychange", attempt);
    };
  }, [job]);

  const stop = useCallback(() => {
    // What waits for the end of this job must not start after all.
    following.current = null;
    running.current?.abort();
  }, []);
  const lab: Lab = {
    ...stored,
    ...devices,
    ...live,
    context,
    setContext,
    setup,
    change: (patch) => setSetup((now) => ({ ...now, ...patch })),
    reload,
    selected: stored.results.some((r) => r.id === selected)
      ? selected
      : (stored.results[0]?.id ?? ""),
    select: setSelected,
    open: (next) => {
      setTab(next);
      window.scrollTo(0, 0);
    },
    job,
    start: (name, work) => {
      if (running.current) return;
      const controller = new AbortController();
      running.current = controller;
      setJob(name);
      void work(controller.signal)
        .catch((error) => {
          if (!(error instanceof DOMException && error.name === "AbortError"))
            setProblem(messageOf(error));
        })
        .finally(() => {
          running.current = null;
          setJob(null);
          const next = following.current;
          following.current = null;
          next?.();
        });
    },
    stop,
    next: (then) => {
      following.current = then;
    },
    attempt: (work) =>
      void work().catch((error) => setProblem(messageOf(error))),
  };
  const Panel = panels[tab];
  return (
    <div className="lab">
      <nav className="segments" aria-label="画面">
        {tabs.map((name) => (
          <button
            type="button"
            key={name}
            aria-current={name === tab ? "page" : undefined}
            onClick={() => lab.open(name)}
          >
            {name}
          </button>
        ))}
      </nav>
      <main>{loaded && <Panel lab={lab} />}</main>
      {problem && <Alert title={problem} onClose={() => setProblem("")} />}
    </div>
  );
}
