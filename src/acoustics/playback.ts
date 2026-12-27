import { linkRequest, native } from "./native";
import type { PlaybackProfile, StimulusFormat } from "./types";

/** An Apple TV has no channel for these: its spatial formats end at top front and top rear. */
export const unreachable = ["TML", "TMR"];
const heights = ["TFL", "TFR", "TRL", "TRR"];

/** The wanted format, or the nearest one that can carry this loudspeaker on its own. */
export function formatFor(
  speaker: string,
  wanted?: StimulusFormat
): StimulusFormat {
  if (heights.includes(speaker)) return "dolbyAtmos";
  // Apple's spatial format low-passes its LFE channel.
  if (speaker === "LFE") return "multiCh";
  if (wanted === "stereo" && speaker !== "FL" && speaker !== "FR")
    return "multiCh";
  return wanted ?? "multiCh";
}

/** A subwoofer gets a sweep of its own range; there is nothing to hear above it. */
export const profileFor = (
  speaker: string,
  profile: PlaybackProfile
): PlaybackProfile =>
  speaker === "LFE" ? { ...profile, startHz: 15, endHz: 400 } : profile;

/** Makes a signal on the iPhone, or finds it if it has been made before, and returns its SHA-256. */
export async function makeSignal(options: {
  speaker: string;
  format: StimulusFormat;
  signal: "sweep" | "noise";
  /** Plays the timing markers of a sweep. */
  reference?: string;
  sweep: Partial<PlaybackProfile>;
}) {
  return (await native<{ id: string }>("stimulus.make", options)).id;
}

export interface Playback {
  duration: number;
  /** Plays Dolby Atmos silence alongside, so that the receiver switches to Atmos. */
  atmosCarrier: boolean;
  output: { name: string; hdmi: boolean; channels: number; sampleRate: number };
  /** Set when the Apple TV stopped by itself. */
  failure?: string;
  stop(): Promise<void>;
}

/** Sends a signal to the Apple TV and starts it. The TV goes silent by itself five seconds after the last sign of life. */
export async function play(
  endpoint: string,
  asset: string,
  title: string,
  {
    signal,
    loop = false,
    beforeStart,
  }: {
    /** Silences the TV at once, whatever else has to be put in order then. */
    signal: AbortSignal;
    loop?: boolean;
    /** Runs once the TV is ready, right before the sound. */
    beforeStart?: () => Promise<void>;
  }
): Promise<Playback> {
  await native("stimulus.push", { id: asset, endpoint });
  signal.throwIfAborted();
  const ready = await linkRequest<
    Omit<Playback, "stop" | "failure"> & { ready?: boolean }
  >(endpoint, "prepare", { kind: "acoustic", asset, title, loop });
  const timers: ReturnType<typeof setInterval>[] = [];
  let stopped: Promise<void> | undefined;
  const stop = () => {
    signal.removeEventListener("abort", stop);
    timers.forEach(clearInterval);
    // Whoever tidies up after an abort waits for the same answer.
    stopped ??= linkRequest(endpoint, "stop").then(
      () => {},
      () => {}
    );
    return stopped;
  };
  signal.addEventListener("abort", stop);
  try {
    if (!ready.ready) throw new Error("Apple TVが再生の準備をできませんでした");
    await beforeStart?.();
    signal.throwIfAborted();
    const { playing } = await linkRequest<{ playing?: boolean }>(
      endpoint,
      "start"
    );
    if (!playing) throw new Error("Apple TVで再生が始まりませんでした");
    signal.throwIfAborted();
  } catch (error) {
    await stop();
    throw error;
  }
  const playback: Playback = {
    duration: ready.duration,
    atmosCarrier: ready.atmosCarrier,
    output: ready.output,
    stop,
  };
  let renewing = false;
  const timer = setInterval(() => {
    if (renewing) return;
    renewing = true;
    linkRequest(endpoint, "renew")
      .catch((error) => {
        playback.failure =
          error instanceof Error ? error.message : String(error);
        clearInterval(timer);
      })
      .finally(() => {
        renewing = false;
      });
  }, 1000);
  timers.push(timer);
  return playback;
}
