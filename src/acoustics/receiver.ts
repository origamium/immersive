import { native } from "./native";

/** What the AV receiver reports while a signal plays. */
export interface ReceiverPlaying {
  on: boolean;
  muted: boolean;
  volume?: number;
  source?: string;
  soundMode?: string;
  /** "Dolby Atmos", "PCM", … ; "Unknown" without a signal. */
  format?: string;
  carrier?: string;
  sampleRate?: string;
  channels?: string;
  speakers: string[];
}

export interface ReceiverSpeaker {
  /** Metres. */
  distance?: number;
  /** dB. */
  level?: number;
  /** Hz; absent for loudspeakers that get the full range. */
  crossover?: number;
}

export interface ReceiverSetup {
  speakers: Record<string, ReceiverSpeaker>;
  /** Every other setting in words, by its name. */
  settings: Record<string, string>;
}

/** The receiver's part of the conditions of one measurement. */
export interface ReceiverRecord {
  playing?: ReceiverPlaying;
  setup?: ReceiverSetup;
  /** What speaks against the measurement, in words. */
  notes?: string[];
}

/** Null when no receiver is connected or it does not answer. */
export const receiverPlaying = () =>
  native<ReceiverPlaying | null>("avr.playing");
export const receiverSetup = () => native<ReceiverSetup>("avr.setup");
export const applyReceiverSetup = (changes: {
  distances?: Record<string, number>;
  levels?: Record<string, number>;
}) => native<true>("avr.apply", changes);

/** Throws when nothing would be heard from the receiver. */
export function assertAudible(p: ReceiverPlaying | null) {
  if (p && !p.on) throw new Error("AVアンプの電源が入っていません");
  if (p?.muted) throw new Error("AVアンプがミュートされています");
}

export const hasSignal = (p: ReceiverPlaying) =>
  !!p.format && p.format !== "Unknown";

/** The signal in one line, the way a receiver's display puts it. */
export const describeSignal = (p: ReceiverPlaying) =>
  [
    p.format === p.carrier || !p.carrier
      ? p.format
      : `${p.format}（${p.carrier}）`,
    p.sampleRate,
    p.channels,
    p.soundMode && p.soundMode !== p.format ? p.soundMode : undefined,
  ]
    .filter(Boolean)
    .join(" · ");

/** What changed between two readings, in words. */
export function receiverChanges(a: ReceiverPlaying, b: ReceiverPlaying) {
  const names = {
    volume: "音量",
    source: "入力",
    soundMode: "サウンドモード",
    format: "信号",
    muted: "ミュート",
    on: "電源",
  } as const;
  const word = (value: string | number | boolean | undefined) =>
    value === undefined
      ? "不明"
      : value === true
        ? "オン"
        : value === false
          ? "オフ"
          : String(value);
  return (Object.keys(names) as (keyof typeof names)[])
    .filter((key) => a[key] !== b[key])
    .map((key) => `${names[key]} ${word(a[key])} → ${word(b[key])}`);
}

// A receiver names height loudspeakers after where they hang; the signal knows only top front and top rear.
const channels: Record<string, string[]> = {
  LFE: ["SW"],
  SBL: ["SBL", "SB"],
  SBR: ["SBR", "SB"],
  TFL: ["TFL", "FHL", "FDL", "TML"],
  TFR: ["TFR", "FHR", "FDR", "TMR"],
  TRL: ["TRL", "RHL", "BDL", "TML"],
  TRR: ["TRR", "RHR", "BDR", "TMR"],
};

/** The receiver's name for one of our loudspeakers, or undefined when it has none. */
export const receiverChannel = (
  speaker: string,
  setup: ReceiverSetup | undefined
) =>
  setup &&
  (channels[speaker] ?? [speaker]).find((name) => name in setup.speakers);
