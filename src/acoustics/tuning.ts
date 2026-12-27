import { InputSession } from "./capture";
import { fractionalBands, NOISE_PERIOD, powerSpectrum, Tape } from "./live";
import { messageOf, pause } from "./measurement";
import { makeSignal, type Playback, play } from "./playback";
import {
  applyReceiverSetup,
  assertAudible,
  receiverPlaying,
  receiverSetup,
} from "./receiver";

export interface TuningPoint {
  /** Metres. */
  distance: number;
  /** Level around the crossover, relative to full scale. */
  db: number;
}

/** Distances to try around the present one: a coarse search, then a fine one around its best. */
const coarse = (current: number) =>
  Array.from({ length: 13 }, (_, i) => current + (i - 6) * 0.4);
const fine = (best: number) =>
  [-0.3, -0.2, -0.1, 0.1, 0.2, 0.3].map((d) => best + d);

/**
 * Finds the subwoofer distance at which the subwoofer and a front loudspeaker add up best around the crossover.
 * The receiver keeps the best one; when the search is stopped, it gets its old value back.
 */
export async function tuneSubwoofer(options: {
  endpoint: string;
  input: string;
  channel: number;
  speaker: string;
  /** Level of the other test signals. */
  amplitudeDBFS: number;
  signal: AbortSignal;
  onStart(info: { crossover: number; current: number; total: number }): void;
  onPoint(point: TuningPoint): void;
}): Promise<{ best: TuningPoint; before: number }> {
  const { signal } = options;
  assertAudible(await receiverPlaying());
  const setup = await receiverSetup(),
    before = setup.speakers.SW?.distance;
  if (before === undefined)
    throw new Error("AVアンプからサブウーファーの距離を読めませんでした");
  // The receiver takes no distances that are 6 m or more apart.
  const others = Object.entries(setup.speakers).flatMap(([name, s]) =>
      name === "SW" || s.distance === undefined ? [] : [s.distance]
    ),
    nearest = Math.max(0, Math.max(...others) - 5.99),
    farthest = Math.min(18, Math.min(...others) + 5.99),
    possible = (d: number) => d >= nearest && d <= farthest;
  // A loudspeaker that gets the full range still meets the subwoofer's LFE filter near here.
  const crossover = setup.speakers[options.speaker]?.crossover ?? 80;
  const asset = await makeSignal({
    speaker: options.speaker,
    format: "multiCh",
    signal: "noise",
    sweep: {
      startHz: crossover / 2,
      endHz: crossover * 2,
      // All of it is bass, so it stays below the loudest that the other signals can be.
      amplitudeDBFS: Math.min(-26, options.amplitudeDBFS),
    },
  });
  let fault: string | undefined;
  const tape = new Tape(NOISE_PERIOD * 2),
    session = new InputSession(
      (samples) => tape.push(samples),
      (reason) => {
        fault = reason;
      }
    );
  const { sampleRate } = await session.start(options.input, options.channel);
  let playback: Playback | undefined,
    changed = false;
  /** Level around the crossover over two periods that begin now. */
  const hear = async () => {
    await pause(300, signal);
    tape.filled = 0;
    for (;;) {
      await pause(100, signal);
      const problem = fault ?? playback?.failure;
      if (problem) throw new Error(problem);
      const samples = tape.latest(NOISE_PERIOD * 2);
      if (samples) return levelAround(samples, sampleRate, crossover);
    }
  };
  try {
    const silence = await hear();
    playback = await play(
      options.endpoint,
      asset,
      "サブウーファーの距離合わせ",
      { signal, loop: true }
    );
    // The receiver mutes for a moment while it takes on the new signal.
    await pause(3000, signal);
    if ((await hear()) < silence + 10)
      throw new Error(
        "テスト音がマイクに届いていません。AVアンプの音量と、マイクの入力端子を確かめてください"
      );
    const points: TuningPoint[] = [];
    const listen = async (wanted: number) => {
      const distance = Math.round(wanted * 100) / 100;
      if (!possible(distance)) return;
      signal.throwIfAborted();
      changed = true;
      await applyReceiverSetup({ distances: { SW: distance } });
      const point = { distance, db: await hear() };
      points.push(point);
      options.onPoint(point);
    };
    const best = () => points.reduce((a, b) => (b.db > a.db ? b : a));
    const first = coarse(before).filter(possible);
    options.onStart({ crossover, current: before, total: first.length + 6 });
    for (const d of first) await listen(d);
    // One loudspeaker alone reads the same at every distance, within a fraction of a decibel.
    if (best().db - Math.min(...points.map((p) => p.db)) < 2)
      throw new Error(
        `距離を変えても音の大きさが変わりませんでした。サブウーファーが鳴っていることと、AVアンプで${options.speaker}の大きさが「小」になっていることを確かめてください`
      );
    for (const d of fine(best().distance)) await listen(d);
    const chosen = best();
    await applyReceiverSetup({ distances: { SW: chosen.distance } });
    changed = false;
    return { best: chosen, before };
  } catch (error) {
    // Writing takes seconds, in which the noise would go on.
    await playback?.stop();
    if (changed)
      await applyReceiverSetup({ distances: { SW: before } }).catch((e) => {
        throw new Error(
          `${messageOf(error)}。サブウーファーの距離を${before.toFixed(2)} mに戻せませんでした（${messageOf(e)}）`
        );
      });
    throw error;
  } finally {
    await playback?.stop();
    await session.stop();
  }
}

/** Mean level of the sixth-octave bands within an octave around `hz`. Averaging decibels makes a cancellation count as much as a peak. */
function levelAround(samples: Float32Array, sampleRate: number, hz: number) {
  const bands = fractionalBands(
    powerSpectrum(samples, false),
    sampleRate,
    6,
    hz / Math.SQRT2,
    hz * Math.SQRT2
  );
  return (
    bands.reduce(
      (sum, b) => sum + 10 * Math.log10(Math.max(b.power, 1e-16)),
      0
    ) / bands.length
  );
}
