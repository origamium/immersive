import {
  convolve,
  fft,
  fftSize,
  type Samples,
  type Spectrum,
  transform,
} from "./fft";

/** Everything here reads an impulse response. `zero` is the sample at time zero. */

const dB = (power: number) => 10 * Math.log10(Math.max(power, 1e-30));

/** `spectrum` multiplied by a gain per frequency, back in time. With `analytic`, the imaginary part is the Hilbert transform. */
function shaped(
  spectrum: Spectrum,
  sampleRate: number,
  gain: (hz: number) => number,
  analytic = false
): Spectrum {
  const n = spectrum.real.length,
    real = new Float64Array(n),
    imaginary = new Float64Array(n);
  for (let i = 0; i <= n / 2; i++) {
    const inner = i > 0 && i < n / 2,
      g = gain((i * sampleRate) / n) * (analytic && inner ? 2 : 1);
    real[i] = spectrum.real[i] * g;
    imaginary[i] = spectrum.imaginary[i] * g;
    if (!analytic && inner) {
      real[n - i] = real[i];
      imaginary[n - i] = -imaginary[i];
    }
  }
  transform(real, imaginary, true);
  return { real, imaginary };
}

/** An octave filter that does not shift time: −3 dB at the band's edges, −50 dB one octave away. */
const octave = (center: number) => (hz: number) =>
  1 / Math.sqrt(1 + (Math.SQRT2 * (hz / center - center / hz)) ** 16);

/** The part of `samples` in one octave band. */
export const octaveBand = (
  samples: Samples,
  sampleRate: number,
  center: number
) =>
  shaped(fft(samples), sampleRate, octave(center)).real.subarray(
    0,
    samples.length
  );

const envelope = (s: Spectrum) =>
  s.real.map((x, i) => Math.hypot(x, s.imaginary[i]));

/** The first local peak that is at least half as high as the highest one. */
function firstPeak(level: Samples, from: number, to: number) {
  let top = 0;
  for (let i = from; i < to; i++) top = Math.max(top, level[i]);
  for (let i = from + 1; i < to - 1; i++)
    if (
      level[i] >= top / 2 &&
      level[i] >= level[i - 1] &&
      level[i] > level[i + 1]
    )
      return i;
  return from;
}

/** Top of the parabola through three points around `i`, in samples. */
function refine(level: Samples, i: number) {
  const [a, b, c] = [level[i - 1], level[i], level[i + 1]],
    bend = a - 2 * b + c;
  return bend < 0 ? i + (0.5 * (a - c)) / bend : i;
}

/**
 * When the direct sound arrives, in seconds after the timing marker of the reference loudspeaker.
 * The response is passed through the marker's own filter, so that both are read off in the same way.
 */
export function arrival(
  ir: Samples,
  sampleRate: number,
  zero: number,
  marker: Samples
) {
  const matched = convolve(convolve(ir, marker), marker.slice().reverse()),
    analytic = envelope(shaped(fft(matched), sampleRate, () => 1, true));
  const peak = firstPeak(analytic, marker.length, ir.length + marker.length);
  return (refine(analytic, peak) - (marker.length - 1) - zero) / sampleRate;
}

/** Whether the cone first moves the same way as in a loudspeaker of the same kind: the sign of the direct sound below 1 kHz. Null when both directions are about equal. */
export function polarity(ir: Samples, sampleRate: number): 1 | -1 | null {
  const band = shaped(
    fft(ir),
    sampleRate,
    (hz) => 1 / Math.sqrt((1 + (120 / hz) ** 8) * (1 + (hz / 1000) ** 8))
  ).real;
  let high = 0,
    low = 0;
  for (const x of band) {
    high = Math.max(high, x);
    low = Math.min(low, x);
  }
  return high > -low * 1.25 ? 1 : -low > high * 1.25 ? -1 : null;
}

export interface EarlyResponse {
  /** Seconds from the direct sound to the first sample. */
  start: number;
  sampleRate: number;
  /** Relative to the direct sound's peak, which is `peak` on the scale of the whole response. */
  impulse: number[];
  peak: number;
  /** Envelope between 500 Hz and 8 kHz, in dB relative to the direct sound. */
  envelope: number[];
}

/** The first 80 ms at full resolution. */
export function earlyResponse(ir: Samples, sampleRate: number): EarlyResponse {
  const level = envelope(
      shaped(
        fft(ir),
        sampleRate,
        (hz) => 1 / Math.sqrt((1 + (500 / hz) ** 8) * (1 + (hz / 8000) ** 8)),
        true
      )
    ),
    direct = firstPeak(level, 0, ir.length);
  const start = Math.max(0, direct - Math.round(sampleRate * 0.003)),
    end = Math.min(ir.length, direct + Math.round(sampleRate * 0.08));
  let peak = 1e-15;
  for (let i = start; i < direct + sampleRate * 0.003; i++)
    peak = Math.max(peak, Math.abs(ir[i]));
  const round = (x: number, digits: number) => Number(x.toFixed(digits));
  return {
    start: (start - direct) / sampleRate,
    sampleRate,
    peak,
    impulse: Array.from(ir.subarray(start, end), (x) => round(x / peak, 5)),
    envelope: Array.from(level.subarray(start, end), (x) =>
      round(Math.max(-80, dB((x / level[direct]) ** 2)), 1)
    ),
  };
}

export interface Reflection {
  /** After the direct sound. */
  seconds: number;
  db: number;
}

/** Peaks of the envelope after the direct sound, the strongest first. */
export function reflections(
  { start, sampleRate, envelope: level }: EarlyResponse,
  { floor = -20, until = 0.05, count = 10 } = {}
): Reflection[] {
  const found: Reflection[] = [];
  const reach = Math.round(sampleRate * 0.0004);
  for (let i = 1; i < level.length - 1; i++) {
    const seconds = start + i / sampleRate;
    if (seconds < 0.0006 || seconds > until || level[i] < floor) continue;
    let top = true;
    for (let j = Math.max(0, i - reach); top && j <= i + reach; j++)
      if (level[j] > level[i] || (level[j] === level[i] && j < i)) top = false;
    if (top) found.push({ seconds, db: level[i] });
  }
  return found.sort((a, b) => b.db - a.db).slice(0, count);
}

export interface ClarityMetric {
  hz: number;
  /** Early to late energy in dB, split at 50 and 80 ms. */
  c50: number;
  c80: number;
  /** Share of the energy within 50 ms, 0…1. */
  d50: number;
  /** Centre time in seconds. */
  ts: number;
}

// IEC 60268-16, male speech: weight per octave band and between neighbours.
const stiBands = [125, 250, 500, 1000, 2000, 4000, 8000];
const alpha = [0.085, 0.127, 0.23, 0.233, 0.309, 0.224, 0.173];
const beta = [0.085, 0.078, 0.065, 0.011, 0.047, 0.095];
const modulations = Array.from({ length: 14 }, (_, i) => 0.63 * 2 ** (i / 3));

/** Clarity per octave band, and the speech transmission index that the room alone allows. */
export function clarity(ir: Samples, sampleRate: number, maxHz: number) {
  const spectrum = fft(ir),
    block = Math.round(sampleRate / 1000);
  let peak = 0;
  for (let i = 1; i < ir.length; i++)
    if (Math.abs(ir[i]) > Math.abs(ir[peak])) peak = i;
  let onset = Math.max(0, peak - Math.round(sampleRate * 0.03));
  while (onset < peak && Math.abs(ir[onset]) < Math.abs(ir[peak]) * 0.1)
    onset++;
  const first = Math.max(0, onset - 20 * block),
    blocks = Math.floor((ir.length - first) / block);
  const bands: ClarityMetric[] = [],
    transmission: number[] = [];
  for (const hz of stiBands) {
    if (hz * Math.SQRT2 > Math.min(maxHz, sampleRate / 2)) break;
    const band = shaped(spectrum, sampleRate, octave(hz)).real,
      energy = new Float64Array(blocks);
    for (let i = 0; i < blocks * block; i++)
      energy[Math.floor(i / block)] += band[first + i] ** 2;
    // The background noise carries on after the room has gone quiet.
    const tail = energy.subarray(Math.floor(blocks * 0.9)),
      noise = tail.reduce((a, b) => a + b, 0) / tail.length;
    let total = 0,
      early50 = 0,
      early80 = 0,
      moment = 0;
    for (let i = 0; i < blocks; i++) {
      energy[i] -= noise;
      const seconds = (first + (i + 0.5) * block - onset) / sampleRate;
      total += energy[i];
      moment += energy[i] * seconds;
      if (seconds < 0.05) early50 += energy[i];
      if (seconds < 0.08) early80 += energy[i];
    }
    if (total <= 0) break;
    const ratio = (early: number) =>
      dB(early / total) - dB(Math.max(1e-6, 1 - early / total));
    bands.push({
      hz,
      c50: ratio(early50),
      c80: ratio(early80),
      d50: Math.min(1, early50 / total),
      ts: moment / total,
    });
    let sum = 0;
    for (const f of modulations) {
      let re = 0,
        im = 0;
      for (let i = 0; i < blocks; i++) {
        const angle = (2 * Math.PI * f * i) / 1000;
        re += energy[i] * Math.cos(angle);
        im += energy[i] * Math.sin(angle);
      }
      const m = Math.min(1, Math.hypot(re, im) / total);
      sum +=
        (Math.min(15, Math.max(-15, 10 * Math.log10(m / (1 - m)))) + 15) / 30;
    }
    transmission.push(sum / modulations.length);
  }
  const sti =
    transmission.length < stiBands.length
      ? null
      : transmission.reduce(
          (sum, value, i) =>
            sum +
            alpha[i] * value -
            (beta[i] ?? 0) * Math.sqrt(value * (transmission[i + 1] ?? 0)),
          0
        );
  return { bands, sti: sti === null ? null : Math.min(1, Math.max(0, sti)) };
}

export interface GroupDelayPoint {
  hz: number;
  /** Seconds after the direct sound. */
  delay: number;
  /** What is left after the delay that belongs to the level response. Flat where an equalizer can also correct the decay. */
  excess: number;
}

export function groupDelay(
  ir: Samples,
  sampleRate: number,
  zero: number,
  minHz: number,
  maxHz: number
): GroupDelayPoint[] {
  const from = Math.max(0, Math.round(zero - sampleRate * 0.02)),
    length = Math.min(ir.length - from, sampleRate),
    fade = Math.floor(length / 4);
  const h = Float64Array.from({ length }, (_, i) => {
    const edge = Math.min(1, (length - i) / fade);
    return ir[from + i] * 0.5 * (1 - Math.cos(Math.PI * edge));
  });
  const n = fftSize(2 * length),
    H = fft(h, n),
    T = fft(
      h.map((x, i) => (x * (from + i - zero)) / sampleRate),
      n
    );
  const power = H.real.map((re, i) => re * re + H.imaginary[i] ** 2);
  // The minimum phase belonging to this level response, through its cepstrum.
  const bin = (hz: number) => Math.round((hz * n) / sampleRate),
    low = bin(minHz),
    high = bin(maxHz);
  const real = Float64Array.from(
    { length: n },
    (_, i) =>
      0.5 *
      Math.log(
        Math.max(
          1e-30,
          power[Math.min(high, Math.max(low, Math.min(i, n - i)))]
        )
      )
  );
  const imaginary = new Float64Array(n);
  transform(real, imaginary, true);
  for (let i = 0; i < n; i++) real[i] *= i < n / 2 ? 2 * i : 0;
  imaginary.fill(0);
  transform(real, imaginary);
  const points: GroupDelayPoint[] = [];
  for (let hz = minHz; hz <= maxHz; hz *= 2 ** (1 / 24)) {
    let weight = 0,
      delay = 0,
      minimum = 0;
    const end = Math.max(bin(hz * 2 ** (1 / 24)), bin(hz) + 1);
    for (let i = bin(hz / 2 ** (1 / 24)); i <= end; i++) {
      weight += power[i];
      delay += T.real[i] * H.real[i] + T.imaginary[i] * H.imaginary[i];
      minimum += (power[i] * real[i]) / sampleRate;
    }
    if (weight > 0)
      points.push({
        hz,
        delay: delay / weight,
        excess: (delay - minimum) / weight,
      });
  }
  return points;
}

export interface Spectrogram {
  hz: number[];
  seconds: number[];
  /** One row per frequency, in dB on the scale of the frequency response. */
  levels: number[];
}

/** Level over time and frequency. Each row is a sixth of an octave wide, so the time resolution improves with frequency. */
export function spectrogram(
  ir: Samples,
  sampleRate: number,
  zero: number,
  minHz: number,
  maxHz: number
): Spectrogram {
  const spectrum = fft(ir),
    n = spectrum.real.length,
    step = 0.005;
  const seconds = Array.from({ length: 105 }, (_, i) => (i - 4) * step),
    hz: number[] = [],
    levels: number[] = [];
  for (let f = minHz; f <= maxHz; f *= 2 ** (1 / 12)) {
    const sigma = f * 0.0491,
      from = Math.max(1, Math.ceil(((f - 4 * sigma) * n) / sampleRate)),
      to = Math.min(n / 2 - 1, Math.floor(((f + 4 * sigma) * n) / sampleRate));
    // At least two samples of the envelope per cell.
    const size = fftSize(
        Math.max(to - from + 1, (2 * n) / (sampleRate * step))
      ),
      real = new Float64Array(size),
      imaginary = new Float64Array(size);
    for (let i = from; i <= to; i++) {
      const g = Math.exp(-0.5 * (((i * sampleRate) / n - f) / sigma) ** 2);
      real[i - from] = spectrum.real[i] * g;
      imaginary[i - from] = spectrum.imaginary[i] * g;
    }
    transform(real, imaginary, true);
    // A lone impulse reads the level of its frequency response.
    const scale = (size * sampleRate) / (n * sigma * Math.sqrt(2 * Math.PI));
    hz.push(f);
    for (const t of seconds) {
      const at = (offset: number) =>
        ((zero + (t + offset) * sampleRate) * size) / n;
      const first = Math.round(at(-step / 2)),
        last = Math.max(first + 1, Math.round(at(step / 2)));
      // The mean would hide a click that is shorter than the cell.
      let peak = 0;
      for (let i = first; i < last; i++) {
        const k = ((i % size) + size) % size;
        peak = Math.max(peak, real[k] ** 2 + imaginary[k] ** 2);
      }
      levels.push(Number(dB(peak * scale * scale).toFixed(1)));
    }
  }
  return { hz, seconds, levels };
}

export interface DistortionPoint {
  /** Frequency of the tone that was played. */
  hz: number;
  /** Harmonics in dB relative to that tone. */
  thd: number;
  second: number;
  third: number;
  /** What background noise alone would read. */
  floor: number;
}

/**
 * Harmonic distortion from one exponential sweep (Farina): deconvolution puts the response of the
 * nth harmonic T·ln n/ln(f2/f1) seconds before the linear one.
 */
export function distortion(
  deconvolved: Samples,
  zero: number,
  {
    sampleRate,
    sweepSeconds,
    startHz,
    endHz,
  }: {
    sampleRate: number;
    sweepSeconds: number;
    startHz: number;
    endHz: number;
  },
  /** Power of the noise per spectrum bin and window sample, already divided by the sweep's spectrum. */
  noise: (hz: number) => number
): DistortionPoint[] {
  const n = deconvolved.length,
    lead = (order: number) =>
      (sweepSeconds * Math.log(order)) / Math.log(endHz / startHz);
  const orders = [1, 2, 3, 4, 5].map((order) => {
    const pre = Math.min(0.01, (lead(2) - lead(1)) / 20),
      end = order === 1 ? 0.5 : lead(order) - lead(order - 1) - 2 * pre;
    const start = Math.round(zero - (lead(order) + pre) * sampleRate),
      length = Math.floor((end + pre) * sampleRate),
      rise = Math.max(1, Math.floor(pre * sampleRate)),
      fall = Math.max(1, Math.floor(length / 4));
    const samples = new Float64Array(length);
    let energy = 0;
    for (let i = 0; i < length; i++) {
      const edge = Math.min(1, i / rise, (length - 1 - i) / fall),
        w = 0.5 * (1 - Math.cos(Math.PI * edge));
      samples[i] = deconvolved[(((start + i) % n) + n) % n] * w;
      energy += w * w;
    }
    return { order, spectrum: fft(samples), energy };
  });
  /** Mean power within a sixth of an octave. */
  const power = (s: Spectrum, hz: number) => {
    const size = s.real.length,
      from = Math.max(1, Math.round((hz * size) / sampleRate / 2 ** (1 / 12))),
      to = Math.max(
        from,
        Math.round(((hz * size) / sampleRate) * 2 ** (1 / 12))
      );
    let sum = 0;
    for (let i = from; i <= to; i++)
      sum += s.real[i] ** 2 + s.imaginary[i] ** 2;
    return sum / (to - from + 1);
  };
  const points: DistortionPoint[] = [],
    top = endHz * 0.9;
  for (let hz = startHz * 1.1; hz * 2 <= top; hz *= 2 ** (1 / 12)) {
    const fundamental = power(orders[0].spectrum, hz);
    if (fundamental <= 0) continue;
    const harmonics = orders
      .slice(1)
      .filter(({ order }) => hz * order <= top)
      .map(({ order, spectrum, energy }) => ({
        level: power(spectrum, hz * order) / fundamental,
        noise: (noise(hz * order) * energy) / fundamental,
      }));
    points.push({
      hz,
      thd: dB(harmonics.reduce((sum, h) => sum + h.level, 0)),
      second: dB(harmonics[0].level),
      third: dB(harmonics[1]?.level ?? 0),
      floor: dB(harmonics.reduce((sum, h) => sum + h.noise, 0)),
    });
  }
  return points;
}
