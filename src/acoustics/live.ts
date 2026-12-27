import { fft } from "./fft";

export type Weighting = "A" | "C" | "Z";

/** IEC 61672 frequency weighting in dB. */
export function weightingAt(hz: number, curve: Weighting) {
  if (curve === "Z") return 0;
  const f = hz * hz,
    high = 12194 ** 2,
    base = (high * f) / ((f + 20.6 ** 2) * (f + high));
  return curve === "C"
    ? 20 * Math.log10(base || 1e-10) + 0.06
    : 20 *
        Math.log10(
          (base * f) / Math.sqrt((f + 107.7 ** 2) * (f + 737.9 ** 2)) || 1e-10
        ) +
        2;
}

/**
 * Mean square per spectrum bin; the bins add up to the mean square of the samples.
 * A steady signal needs a window. Noise that repeats with the length of the spectrum must not have one.
 */
export function powerSpectrum(samples: Float32Array, windowed: boolean) {
  const n = samples.length,
    input = Float64Array.from(samples);
  let energy = n;
  if (windowed) {
    energy = 0;
    for (let i = 0; i < n; i++) {
      const w = 0.5 * (1 - Math.cos((2 * Math.PI * (i + 0.5)) / n));
      input[i] *= w;
      energy += w * w;
    }
  }
  const { real, imaginary } = fft(input);
  return Float64Array.from(
    { length: n / 2 + 1 },
    (_, i) =>
      ((real[i] ** 2 + imaginary[i] ** 2) * (i && i < n / 2 ? 2 : 1)) /
      (n * energy)
  );
}

/** Weighted level in dB relative to full scale. */
export function weightedLevel(
  power: Float64Array,
  sampleRate: number,
  curve: Weighting
) {
  const step = sampleRate / (2 * (power.length - 1));
  let sum = 0;
  // Below 10 Hz there is only the microphone's own drift.
  for (let i = Math.ceil(10 / step); i < power.length; i++)
    sum += power[i] * 10 ** (weightingAt(i * step, curve) / 10);
  return 10 * Math.log10(Math.max(sum, 1e-16));
}

export interface Band {
  hz: number;
  /** Mean square within the band. */
  power: number;
}

/** Bands of a fraction of an octave around 1 kHz. */
export function fractionalBands(
  power: Float64Array,
  sampleRate: number,
  fraction: number,
  minHz = 20,
  maxHz = 20000
): Band[] {
  const step = sampleRate / (2 * (power.length - 1)),
    total = new Float64Array(power.length + 1);
  for (let i = 0; i < power.length; i++) total[i + 1] = total[i] + power[i];
  /** Mean square below a frequency; a bin reaches half a step to both sides. */
  const below = (hz: number) => {
    const x = Math.min(power.length, Math.max(0, hz / step + 0.5)),
      i = Math.floor(x);
    return total[i] + (x - i) * ((total[i + 1] ?? total[i]) - total[i]);
  };
  const bands: Band[] = [];
  for (
    let k = Math.ceil(fraction * Math.log2(minHz / 1000) - 0.01);
    1000 * 2 ** (k / fraction) <= Math.min(maxHz * 1.01, sampleRate / 2.1);
    k++
  ) {
    const hz = 1000 * 2 ** (k / fraction),
      edge = 2 ** (1 / (2 * fraction));
    bands.push({ hz, power: below(hz * edge) - below(hz / edge) });
  }
  return bands;
}

// ISO/R 1996: octave-band level L = a + b·NR.
const nrA = [35.5, 22, 12, 4.8, 0, -3.5, -6.1, -8],
  nrB = [0.79, 0.87, 0.93, 0.974, 1, 1.015, 1.025, 1.03];
// ANSI S12.2: one row per curve from NC-15 to NC-65.
const nc = [
  [47, 36, 29, 22, 17, 14, 12, 11],
  [51, 40, 33, 26, 22, 19, 17, 16],
  [54, 44, 37, 31, 27, 24, 22, 21],
  [57, 48, 41, 35, 31, 29, 28, 27],
  [60, 52, 45, 40, 36, 34, 33, 32],
  [64, 56, 50, 45, 41, 39, 38, 37],
  [67, 60, 54, 49, 46, 44, 43, 42],
  [71, 64, 58, 54, 51, 49, 48, 47],
  [74, 67, 62, 58, 56, 54, 53, 52],
  [77, 71, 67, 63, 61, 59, 58, 57],
  [80, 75, 71, 68, 66, 64, 63, 62],
];

/** The noise rating curves that octave-band sound pressure levels (63 Hz to 8 kHz) just touch. */
export function noiseRating(levels: number[]) {
  const nr = Math.max(...levels.map((l, i) => (l - nrA[i]) / nrB[i]));
  const touched = levels.map((level, i) => {
    const row = nc.findIndex((curve) => curve[i] >= level);
    // One step above the last curve: louder than NC is defined for.
    if (row < 0) return 70;
    if (row === 0) return 15 - (nc[0][i] - level);
    const [low, high] = [nc[row - 1][i], nc[row][i]];
    return 15 + 5 * (row - 1 + (level - low) / (high - low));
  });
  return { nr, nc: Math.max(...touched) };
}
export const ncText = (nc: number) =>
  nc > 65 ? "NC-65超" : nc < 15 ? "NC-15未満" : `NC-${nc.toFixed(0)}`;

/** The newest samples of a running input. */
export class Tape {
  private samples: Float32Array;
  private next = 0;
  filled = 0;
  constructor(length: number) {
    this.samples = new Float32Array(length);
  }
  push(input: Float32Array) {
    const { length } = this.samples,
      from = input.length > length ? input.subarray(-length) : input,
      room = length - this.next;
    this.samples.set(from.subarray(0, room), this.next);
    if (from.length > room) this.samples.set(from.subarray(room), 0);
    this.next = (this.next + from.length) % length;
    this.filled = Math.min(length, this.filled + from.length);
  }
  /** The last `count` samples in order, or null while there are not that many. */
  latest(count: number): Float32Array | null {
    if (this.filled < count) return null;
    const { length } = this.samples,
      start = (this.next - count + length) % length;
    return Float32Array.from(
      { length: count },
      (_, i) => this.samples[(start + i) % length]
    );
  }
}

/** Length of a spectrum, and of one period of our own test noise. */
export const NOISE_PERIOD = 32768;
const BLOCK = 8192,
  HOP = BLOCK / 2;
export const weightings = ["A", "C", "Z"] as const;

class Meter {
  fast = 0;
  slow = 0;
  max = 0;
  private sum = 0;
  private count = 0;
  add(square: number, seconds: number) {
    const follow = (now: number, time: number) =>
      this.count
        ? now + (1 - Math.exp(-seconds / time)) * (square - now)
        : square;
    this.fast = follow(this.fast, 0.125);
    this.slow = follow(this.slow, 1);
    this.max = Math.max(this.max, this.fast);
    this.sum += square;
    this.count++;
  }
  /** Mean over the whole time. */
  get mean() {
    return this.sum / (this.count || 1);
  }
}

export interface Loudness {
  fast: number;
  slow: number;
  mean: number;
  max: number;
}

/** Reads a running input as a sound level meter and a spectrum analyser do. Levels are in dB relative to full scale. */
export class LiveAnalyzer {
  /** Our own noise repeats with the length of the spectrum, which then needs no window. */
  periodic = false;
  /** Seconds over which the spectrum is averaged. With Infinity it is the mean since the last reset. */
  time = 1;
  private readonly sampleRate: number;
  private tape = new Tape(NOISE_PERIOD);
  private since = 0;
  private spectrum?: Float64Array;
  private spectra = 0;
  private meters = { A: new Meter(), C: new Meter(), Z: new Meter() };
  private blocks = new Float64Array(BLOCK / 2 + 1);
  private blockCount = 0;
  constructor(sampleRate: number) {
    this.sampleRate = sampleRate;
  }
  reset() {
    this.spectrum = undefined;
    this.spectra = 0;
    this.tape.filled = 0;
    this.since = 0;
    this.meters = { A: new Meter(), C: new Meter(), Z: new Meter() };
    this.blocks.fill(0);
    this.blockCount = 0;
  }
  push(samples: Float32Array) {
    for (let i = 0; i < samples.length; ) {
      const part = samples.subarray(i, i + HOP - this.since);
      this.tape.push(part);
      i += part.length;
      this.since += part.length;
      if (this.since === HOP) {
        this.since = 0;
        this.meter();
      }
    }
    const newest = this.tape.latest(NOISE_PERIOD);
    if (!newest || !samples.length) return;
    this.spectra += 1;
    const power = powerSpectrum(newest, !this.periodic),
      share =
        this.time === Number.POSITIVE_INFINITY
          ? 1 / this.spectra
          : 1 - Math.exp(-samples.length / this.sampleRate / this.time);
    const before = this.spectrum;
    this.spectrum = before
      ? before.map((x, i) => x + share * (power[i] - x))
      : power;
  }
  private meter() {
    const block = this.tape.latest(BLOCK);
    if (!block) return;
    // Hann windows that overlap by half hear every moment equally loud.
    const power = powerSpectrum(block, true);
    for (const curve of weightings)
      this.meters[curve].add(
        10 ** (weightedLevel(power, this.sampleRate, curve) / 10),
        HOP / this.sampleRate
      );
    for (let i = 0; i < power.length; i++) this.blocks[i] += power[i];
    this.blockCount++;
  }
  /** Empty until a whole spectrum has been recorded. */
  bands(fraction: number): { hz: number; db: number }[] {
    return this.spectrum
      ? fractionalBands(this.spectrum, this.sampleRate, fraction).map((b) => ({
          hz: b.hz,
          db: 10 * Math.log10(Math.max(b.power, 1e-16)),
        }))
      : [];
  }
  loudness(curve: Weighting): Loudness {
    const { fast, slow, mean, max } = this.meters[curve],
      dB = (x: number) => 10 * Math.log10(Math.max(x, 1e-16));
    return { fast: dB(fast), slow: dB(slow), mean: dB(mean), max: dB(max) };
  }
  /** Mean octave-band levels from 63 Hz to 8 kHz. */
  octaves(): number[] {
    return fractionalBands(this.blocks, this.sampleRate, 1, 62, 8001).map(
      (b) => 10 * Math.log10(Math.max(b.power / (this.blockCount || 1), 1e-16))
    );
  }
}
