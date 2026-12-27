import { InputSession } from "./capture";
import { fractionalBands, NOISE_PERIOD, powerSpectrum, Tape } from "./live";
import { messageOf, pause } from "./measurement";
import { makeSignal, play } from "./playback";
import { applyReceiverSetup, receiverSetup } from "./receiver";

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
  signal: AbortSignal;
  onStart(info: { crossover: number; current: number; total: number }): void;
  onPoint(point: TuningPoint): void;
}): Promise<{ best: TuningPoint; before: number }> {
  const { signal } = options,
    setup = await receiverSetup(),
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
    sweep: { startHz: crossover / 2, endHz: crossover * 2, amplitudeDBFS: -26 },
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
  let playback: Awaited<ReturnType<typeof play>> | undefined,
    changed = false;
  try {
    playback = await play(
      options.endpoint,
      asset,
      "サブウーファーの距離合わせ",
      {
        loop: true,
      }
    );
    const problem = () => fault ?? playback?.failure;
    // The receiver mutes for a moment while it takes on the new signal.
    await pause(3000, signal);
    const points: TuningPoint[] = [];
    const listen = async (wanted: number) => {
      const distance = Math.round(wanted * 100) / 100;
      if (!possible(distance)) return;
      signal.throwIfAborted();
      changed = true;
      await applyReceiverSetup({ distances: { SW: distance } });
      // Two periods that began after the change.
      await pause(300, signal);
      tape.filled = 0;
      let samples: Float32Array | null = null;
      while (!samples) {
        await pause(100, signal);
        const reason = problem();
        if (reason) throw new Error(reason);
        samples = tape.latest(NOISE_PERIOD * 2);
      }
      const point = {
        distance,
        db: levelAround(samples, sampleRate, crossover),
      };
      points.push(point);
      options.onPoint(point);
    };
    const best = () => points.reduce((a, b) => (b.db > a.db ? b : a));
    const first = coarse(before).filter(possible);
    options.onStart({ crossover, current: before, total: first.length + 6 });
    for (const d of first) await listen(d);
    for (const d of fine(best().distance)) await listen(d);
    const chosen = best();
    await applyReceiverSetup({ distances: { SW: chosen.distance } });
    changed = false;
    return { best: chosen, before };
  } catch (error) {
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
