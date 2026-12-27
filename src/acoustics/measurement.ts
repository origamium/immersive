import { type Level, Recorder } from "./capture";
import { speakerName } from "./defaults";
import { putLocal } from "./local";
import { analyzeLocalCapture } from "./localAnalysis";
import type { StimulusRecord } from "./native";
import {
  formatFor,
  makeSignal,
  type Playback,
  play,
  profileFor,
} from "./playback";
import {
  describeSignal,
  hasSignal,
  type ReceiverPlaying,
  receiverChanges,
  receiverPlaying,
  receiverSetup,
} from "./receiver";
import type {
  AnalysisResult,
  LocalCapture,
  MeasurementContext,
  StimulusFormat,
} from "./types";

export const messageOf = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

export const pause = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const stopped = () => new DOMException("停止しました", "AbortError");
    if (signal.aborted) {
      reject(stopped());
      return;
    }
    const abort = () => {
      clearTimeout(timer);
      reject(stopped());
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", abort);
      resolve();
    }, ms);
    signal.addEventListener("abort", abort, { once: true });
  });

export interface Step {
  speaker: string;
  pass: number;
  index: number;
  total: number;
  text: string;
}

export interface RunOptions {
  /** Null when another device plays the signal. */
  endpoint: { id: string; name: string } | null;
  /** The conditions that all loudspeakers share. */
  context: MeasurementContext;
  speakers: string[];
  format?: StimulusFormat;
  /** The owner's own file instead of the sweeps made here. */
  asset?: StimulusRecord;
  input: string;
  channel: number;
  signal: AbortSignal;
  /** Without an Apple TV: resolves once the other device has played the signal. */
  played?: Promise<void>;
  onStep(step: Step): void;
  onLevel(level: Level): void;
  onSignal(signal: ReceiverPlaying): void;
  onResult(result: AnalysisResult): Promise<void>;
}

/** Whether a sound mode sends a channel to loudspeakers other than its own. Plain stereo folds everything into the front pair. */
const spreads = (mode: string, speaker: string) =>
  /dsur|dolby surround|neural|auro|virtual|multi ch stereo|matrix|arena|jazz|game|mono/i.test(
    mode
  ) ||
  (/stereo/i.test(mode) && speaker !== "FL" && speaker !== "FR");

/** The first timing marker comes this long after the start. The receiver has to have settled on the signal by then. */
const MARKER_SECONDS = 3;

/** One sweep from one loudspeaker, recorded. */
async function sweep(
  options: RunOptions,
  speaker: string,
  pass: number,
  run: string,
  say: (text: string) => void
): Promise<{
  capture: LocalCapture;
  playing?: ReceiverPlaying;
  notes: string[];
}> {
  const { asset, endpoint, signal } = options,
    format = asset?.mediaProfile ?? formatFor(speaker, options.format),
    context: MeasurementContext = {
      ...options.context,
      speakerId: speaker,
      format,
      profile: asset
        ? { ...options.context.profile, ...sweepOf(asset) }
        : profileFor(speaker, options.context.profile),
      // One loudspeaker plays the markers of all files, so arrival times can be compared.
      referenceSpeaker: asset ? asset.context.referenceSpeaker : "FL",
      run: { id: run, pass },
      player: endpoint?.name,
    };
  let fault: string | undefined, playback: Playback | undefined;
  const recorder = new Recorder(options.onLevel, (reason) => {
    fault = reason;
  });
  const record = async () => {
    await recorder.start(context, options.input, {
      channel: options.channel,
      purpose: "sweep",
    });
  };
  const heard: ReceiverPlaying[] = [];
  try {
    if (endpoint) {
      say("信号を準備しています");
      const id =
        asset?.id ??
        (await makeSignal({
          speaker,
          format,
          signal: "sweep",
          reference: "FL",
          sweep: context.profile,
        }));
      if (signal.aborted) throw new DOMException("停止しました", "AbortError");
      playback = await play(
        endpoint.id,
        id,
        `${speakerName(speaker)} · スイープ`,
        {
          beforeStart: record,
        }
      );
      say("測定しています");
      const start = performance.now(),
        seconds = () => (performance.now() - start) / 1000;
      let reading = false,
        next = 0;
      // The file ends with two seconds of silence, enough for a late start.
      while (seconds() < playback.duration) {
        await pause(200, signal);
        const problem = fault ?? playback.failure;
        if (problem && seconds() < playback.duration - 1)
          throw new Error(problem);
        if (!reading && seconds() >= next) {
          const settled = seconds() >= MARKER_SECONDS;
          reading = true;
          next = seconds() + 1;
          void receiverPlaying()
            .then((playing) => {
              if (!playing) return;
              options.onSignal(playing);
              if (settled && hasSignal(playing)) heard.push(playing);
            })
            .catch(() => {})
            .finally(() => {
              reading = false;
            });
        }
        const last = heard.at(-1);
        // The receiver gets a few seconds more to recognise Dolby Atmos.
        if (speaker.startsWith("T") && last && seconds() > 6 && !isAtmos(last))
          throw new Error(
            `高さのスピーカーへの信号がDolby Atmosで届いていません（AVアンプの表示: ${describeSignal(last)}）`
          );
      }
    } else {
      await record();
      say("ほかの機器で信号を再生してください");
      let played = false;
      void options.played?.then(() => {
        played = true;
      });
      while (!played) {
        await pause(200, signal);
        if (fault) throw new Error(fault);
      }
    }
  } catch (error) {
    await recorder.stop(messageOf(error));
    throw error;
  } finally {
    await playback?.stop();
  }
  const capture = await recorder.stop();
  if (capture?.status !== "complete")
    throw new Error(capture?.reason ?? "録音が完了しませんでした");
  const [first, playing] = [heard[0], heard.at(-1)],
    notes: string[] = [];
  if (first && playing) {
    const changes = receiverChanges(first, playing);
    if (changes.length)
      notes.push(
        `測定中にAVアンプの状態が変わりました（${changes.join("、")}）`
      );
    if (spreads(playing.soundMode ?? "", speaker))
      notes.push(
        `サウンドモード「${playing.soundMode}」では、ほかのスピーカーも同時に鳴ることがあります`
      );
  } else if (format === "dolbyAtmos")
    notes.push("Dolby Atmosで届いたかどうかは、AVアンプで確認していません");
  return { capture, playing, notes };
}

const isAtmos = (p: ReceiverPlaying) => /atmos/i.test(p.format ?? "");

const sweepOf = ({ context: { profile } }: StimulusRecord) => ({
  sampleRate: profile.sampleRate,
  amplitudeDBFS: profile.amplitudeDBFS,
  sweepSeconds: profile.sweepSeconds,
  startHz: profile.startHz,
  endHz: profile.endHz,
});

/**
 * Measures the loudspeakers one after another. A recording is analysed while the next sweep plays.
 * Returns what could not be analysed; an error means that the run stopped.
 */
export async function runMeasurement(options: RunOptions): Promise<string[]> {
  const run = crypto.randomUUID(),
    // Another device is started by hand, once.
    passes = options.endpoint ? options.context.profile.repeats : 1;
  const steps = options.speakers.flatMap((speaker) =>
    Array.from({ length: passes }, (_, i) => ({ speaker, pass: i + 1 }))
  );
  const idle = await receiverPlaying().catch(() => null);
  if (idle && !idle.on) throw new Error("AVアンプの電源が入っていません");
  if (idle?.muted) throw new Error("AVアンプがミュートされています");
  // The receiver takes several seconds to list its setup. The first sweep does not wait for it.
  const setup = idle ? receiverSetup().catch(() => undefined) : undefined;
  const failures: string[] = [];
  let analysing = Promise.resolve();
  try {
    for (const [index, { speaker, pass }] of steps.entries()) {
      const { capture, playing, notes } = await sweep(
        options,
        speaker,
        pass,
        run,
        (text) =>
          options.onStep({ speaker, pass, index, total: steps.length, text })
      );
      analysing = analysing.then(async () => {
        try {
          capture.context.receiver = { playing, setup: await setup, notes };
          await putLocal("captures", capture.id, capture);
          // A finished recording is worth its analysis even if the run is stopped now.
          const result = await analyzeLocalCapture(
            capture,
            new AbortController().signal
          );
          await options.onResult(result);
        } catch (error) {
          failures.push(`${speakerName(speaker)}: ${messageOf(error)}`);
          // The recording stays complete, so it can be analysed again.
          await putLocal("captures", capture.id, {
            ...capture,
            reason: messageOf(error),
          });
        }
      });
    }
  } finally {
    await analysing;
  }
  return failures;
}
