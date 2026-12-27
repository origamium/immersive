import { bandLevel, soundSpeed } from "./analysis";
import { isSM58 } from "./microphones";
import { type ReceiverSpeaker, receiverChannel } from "./receiver";
import type { AnalysisResult } from "./types";

export interface AlignmentRow {
  speaker: string;
  /** The receiver's name for it. */
  channel?: string;
  /** Seconds after the reference loudspeaker; null for a subwoofer, whose sound has no sharp start. */
  late: number | null;
  /** dB above the reference loudspeaker, for a subwoofer above its share of the LFE channel. Null when they cannot be compared. */
  louder: number | null;
  /** Moves the other way first than the reference loudspeaker. */
  inverted: boolean;
  /** Its signal also comes from a neighbour, so there is nothing to suggest. */
  shared: boolean;
  /** As set in the receiver during the measurement. */
  current?: ReceiverSpeaker;
  /** What would make it arrive together with the reference and equally loud. */
  distance?: number;
  level?: number;
}

const mean = (values: number[]) =>
  values.reduce((a, b) => a + b, 0) / values.length;

const volumeOf = (r: AnalysisResult) => r.context.receiver?.playing?.volume;

/** Compares the loudspeakers of one run with FL, or with the first one if FL is missing. The one compared with comes first. */
export function alignment(results: AnalysisResult[]): AlignmentRow[] {
  const usable = results.filter((r) => r.quality.level !== "invalid"),
    // The volume may have been turned between two sweeps, so it has to be known for all of them.
    known = usable.filter((r) => volumeOf(r) !== undefined).length,
    comparable = known === 0 || known === usable.length;
  const speakers = new Map<string, AnalysisResult[]>();
  for (const r of usable)
    speakers.set(r.context.speakerId, [
      ...(speakers.get(r.context.speakerId) ?? []),
      r,
    ]);
  const facts = [...speakers].map(([speaker, list]) => {
    const sub = speaker === "LFE",
      { context } = list[0],
      // A vocal microphone hears so little bass that every subwoofer would seem too soft.
      deaf = sub && isSM58(context) && !context.calibration;
    const delays = list.flatMap((r) => r.delaySeconds ?? []),
      levels = list.flatMap((r) => {
        const level = sub
          ? bandLevel(r.response, 30, 80)
          : bandLevel(r.response, 500, 2000);
        return level === null || deaf || !comparable
          ? []
          : [level - (volumeOf(r) ?? 0)];
      });
    return {
      speaker,
      delay: delays.length ? mean(delays) : null,
      level: levels.length ? mean(levels) : null,
      polarity: list.find((r) => r.polarity)?.polarity ?? null,
      setup: list.find((r) => r.context.receiver?.setup)?.context.receiver
        ?.setup,
      speed: soundSpeed(context.room.temperature),
    };
  });
  const reference =
    facts.find((f) => f.speaker === "FL") ??
    facts.find((f) => f.speaker !== "LFE");
  if (!reference) return [];
  return [reference, ...facts.filter((f) => f !== reference)].map((f) => {
    const channel = receiverChannel(f.speaker, f.setup),
      current = channel ? f.setup?.speakers[channel] : undefined;
    const late =
      f.delay === null || reference.delay === null
        ? null
        : f.delay - reference.delay;
    // A receiver plays the LFE channel 10 dB louder than the others.
    const louder =
      f.level === null || reference.level === null
        ? null
        : f.level - reference.level - (f.speaker === "LFE" ? 10 : 0);
    // Between six height loudspeakers a receiver shares every height signal, so none can be judged alone.
    const shared =
      f.speaker.startsWith("T") &&
      !!f.setup &&
      "TML" in f.setup.speakers &&
      channel !== "TML";
    const bounded = (value: number, low: number, high: number, step: number) =>
      Math.min(high, Math.max(low, Math.round(value / step) * step));
    return {
      speaker: f.speaker,
      channel,
      late,
      louder,
      inverted:
        !!f.polarity &&
        !!reference.polarity &&
        f.polarity !== reference.polarity,
      current,
      shared,
      // The receiver holds the nearer loudspeakers back, so a late one has to be entered as farther away.
      distance:
        shared || late === null || current?.distance === undefined
          ? undefined
          : bounded(current.distance + late * f.speed, 0, 18, 0.01),
      level:
        shared || louder === null || current?.level === undefined
          ? undefined
          : bounded(current.level - louder, -12, 12, 0.5),
    };
  });
}
