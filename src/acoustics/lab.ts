import { useEffect, useRef, useState } from "react";
import { type Level, type MicrophoneInput, preferredInput } from "./capture";
import { speakerName } from "./defaults";
import { withDetails } from "./local";
import type { Step } from "./measurement";
import type { LinkEndpoint } from "./native";
import type { ReceiverPlaying } from "./receiver";
import type { TuningPoint } from "./tuning";
import type {
  AmbientObservation,
  AnalysisResult,
  Experiment,
  LocalCapture,
  MeasurementContext,
  StimulusFormat,
} from "./types";
import type { Signal } from "./ui";

export const tabs = ["測定", "解析", "調整", "ライブ", "履歴", "設定"] as const;
export type Tab = (typeof tabs)[number];

/** Stands for a device that plays the signal without this app. */
export const OTHER = "other";

/** What was chosen last. */
export interface Setup {
  /** Id of an Apple TV, or OTHER. */
  player: string;
  input: string;
  channel: number;
  speakers: string[];
  format: StimulusFormat | "auto";
  /** Fraction of an octave; 0 for none. */
  smoothing: number;
}
export const initialSetup: Setup = {
  player: "",
  input: "",
  channel: 1,
  speakers: ["FL"],
  format: "auto",
  smoothing: 12,
};

export interface RunState {
  step?: Step;
  receiver?: ReceiverPlaying;
  /** Results of the running or last measurement. */
  results: string[];
  /** Another device has to play the signal; to be called once it has. */
  played?(): void;
}

export interface TuningState {
  speaker: string;
  crossover: number;
  /** Distance before the search, in metres. */
  before: number;
  total: number;
  points: TuningPoint[];
  best?: TuningPoint;
}

export type Job =
  | "測定"
  | "ノイズ"
  | "ライブ"
  | "録音"
  | "距離"
  | "解析"
  | "書き込み";

/** What all screens share. */
export interface Lab {
  context: MeasurementContext;
  setContext(next: MeasurementContext): void;
  setup: Setup;
  change(patch: Partial<Setup>): void;
  endpoints: LinkEndpoint[];
  inputs: MicrophoneInput[];
  /** Null without a receiver. */
  receiver: ReceiverPlaying | null;
  results: AnalysisResult[];
  captures: LocalCapture[];
  experiments: Experiment[];
  observations: AmbientObservation[];
  reload(): Promise<void>;
  /** The result shown under 「解析」. */
  selected: string;
  select(id: string): void;
  open(tab: Tab): void;
  /** Microphone and Apple TV do one thing at a time. */
  job: Job | null;
  start(job: Job, work: (signal: AbortSignal) => Promise<void>): void;
  stop(): void;
  /** Runs `then` as soon as the present job has ended. */
  next(then: () => void): void;
  /** Runs something short and shows what went wrong. */
  attempt(work: () => Promise<void>): void;
  run: Signal<RunState>;
  tuning: Signal<TuningState | null>;
  level: Signal<Level>;
}

/** The Apple TV to play through, or undefined if none is paired or another device plays. */
export const playerOf = ({ endpoints, setup }: Lab) => {
  const paired = endpoints.filter((e) => e.paired);
  return setup.player === OTHER
    ? undefined
    : (paired.find((e) => e.id === setup.player) ??
        paired.find((e) => e.online) ??
        paired[0]);
};

/** The microphone to record with and its channel. The one chosen last may have been unplugged since. */
export const inputOf = ({ inputs, setup }: Pick<Lab, "inputs" | "setup">) => {
  const input = preferredInput(inputs, setup.input);
  return { input, channel: Math.min(setup.channel, input?.channels ?? 1) };
};

const time = (iso: string) => {
  const date = new Date(iso),
    now = new Date();
  return date.toLocaleString("ja-JP", {
    year: date.getFullYear() === now.getFullYear() ? undefined : "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
};
export { time as formatTime };

/** What was measured, without when. */
export function nameOf({ source, title, context }: AnalysisResult) {
  if (source !== "sweep") return title;
  const name = speakerName(context.speakerId),
    pass = context.run?.pass ?? 1;
  return pass > 1 ? `${name}（${pass}回目）` : name;
}

export const placeName = ({ context }: AnalysisResult) =>
  context.positionName || "測定点";

/** One line that tells a result from all others. */
export const describe = (r: AnalysisResult) =>
  [nameOf(r), r.source === "sweep" && placeName(r), time(r.createdAt)]
    .filter(Boolean)
    .join(" · ");

/** A result together with its curves. While those of the next one are read, the last one stays. */
export function useDetails(result: AnalysisResult | undefined) {
  const [full, setFull] = useState<AnalysisResult>();
  useEffect(() => {
    let current = true;
    if (result)
      void withDetails(result).then((r) => {
        if (current) setFull(r);
      });
    return () => {
      current = false;
    };
  }, [result]);
  return full;
}

/** Ends a job that makes no sense without its screen as soon as that is left. */
export function useStopOnLeave({ job, stop }: Lab, name: Job) {
  const running = useRef(false);
  running.current = job === name;
  useEffect(
    () => () => {
      if (running.current) stop();
    },
    [stop]
  );
}

export interface ResultGroup {
  key: string;
  title: string;
  results: AnalysisResult[];
}

/** Results that were measured together, the newest group first. */
export function groupResults(results: AnalysisResult[]): ResultGroup[] {
  const groups = new Map<string, AnalysisResult[]>();
  for (const r of results) {
    const key = r.context.run?.id ?? r.id;
    groups.set(key, [...(groups.get(key) ?? []), r]);
  }
  return [...groups]
    .map(([key, list]) => {
      const sorted = list.sort((a, b) =>
        a.createdAt.localeCompare(b.createdAt)
      );
      const [first] = sorted;
      return {
        key,
        title: `${time(first.createdAt)} · ${first.source === "sweep" ? placeName(first) : "読み込み・平均"}`,
        results: sorted,
      };
    })
    .sort((a, b) =>
      b.results[0].createdAt.localeCompare(a.results[0].createdAt)
    );
}
