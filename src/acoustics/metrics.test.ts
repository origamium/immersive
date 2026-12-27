import { describe, expect, it } from "vitest";
import { initialContext } from "./defaults";
import {
  analyzeImpulse,
  analyzeSweep,
  generateStimulus,
  sincSample,
  stimulusParts,
} from "./dsp";
import { fft } from "./fft";
import {
  clarity,
  earlyResponse,
  groupDelay,
  reflections,
  spectrogram,
} from "./metrics";

const fs = 48000;
const random = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return (t ^ (t >>> 14)) / 2147483648;
};
const at = <T extends { hz: number }>(points: T[], hz: number) =>
  points.reduce((a, b) =>
    Math.abs(Math.log(a.hz / hz)) < Math.abs(Math.log(b.hz / hz)) ? a : b
  );

describe("analyses of one sweep", () => {
  const context = initialContext();
  Object.assign(context.profile, {
    sampleRate: fs,
    sweepSeconds: 4,
    startHz: 20,
    endHz: 20000,
    amplitudeDBFS: -30,
  });
  context.speakerId = "C";
  context.referenceSpeaker = "FL";

  it("reads harmonics, arrival and polarity of a loudspeaker against the reference", () => {
    const parts = stimulusParts(context.profile),
      signal = generateStimulus(context.profile),
      amplitude = 10 ** (-30 / 20),
      noise = random(3);
    // 2nd harmonic at −40 dB and 3rd at −50 dB of a full-level tone, 3.37 ms late, wired the other way round.
    const second = 0.02 / amplitude,
      third = 0.04 * 10 ** (-10 / 20) * 0.316227766 * 10 ** 0.5;
    const cubic = third / amplitude ** 2;
    const late = 0.00337 * fs;
    const swept = signal.map((x, i) =>
      i >= parts.sweepStart && i < parts.sweepStart + parts.sweep.length ? x : 0
    );
    const played = swept.map((x) => x + second * x * x + cubic * x ** 3);
    const samples = Float32Array.from(
      { length: signal.length + 6000 },
      (_, i) => {
        const j = i - 2000,
          marker = (signal[j] ?? 0) - (swept[j] ?? 0);
        return (
          0.5 * marker -
          0.4 * sincSample(played, j - late, 16, false) +
          noise() * 1e-6
        );
      }
    );
    const result = analyzeSweep(samples, fs, context);
    expect(result.delaySeconds).toBeCloseTo(0.00337, 5);
    expect(result.polarity).toBe(-1);
    for (const hz of [100, 1000, 3000]) {
      const point = at(result.distortion ?? [], hz);
      expect(point.second).toBeCloseTo(-40, 0);
      expect(point.third).toBeCloseTo(-50, 0);
      expect(point.thd).toBeCloseTo(-39.6, 0);
      expect(point.floor).toBeLessThan(-65);
    }
    // The noise reads the same with and without a loudspeaker.
    expect(at(result.noiseFloor ?? [], 1000).db).toBeLessThan(-50);
    expect(at(result.groupDelay ?? [], 1000).delay).toBeCloseTo(0.00337, 4);
    expect(result.early?.envelope.length).toBeGreaterThan(3000);
  });
});

describe("analyses of an impulse response", () => {
  const decaying = (t60: number, seed = 11) => {
    const noise = random(seed);
    return Float64Array.from(
      { length: fs * 2 },
      (_, i) => noise() * 10 ** ((-3 * i) / fs / t60)
    );
  };

  it("matches the clarity and speech transmission of an exponential decay", () => {
    const t60 = 0.8,
      rate = 13.8155 / t60,
      runs = Array.from({ length: 16 }, (_, i) =>
        clarity(decaying(t60, i * 7919 + 1), fs, 20000)
      );
    expect(runs[0].bands.map((b) => b.hz)).toEqual([
      125, 250, 500, 1000, 2000, 4000, 8000,
    ]);
    // One noise burst scatters around the ideal decay; the mean does not.
    const mean = (values: number[]) =>
      values.reduce((a, b) => a + b) / values.length;
    for (let i = 2; i < 7; i++) {
      const band = runs.map((r) => r.bands[i]);
      expect(
        Math.abs(mean(band.map((b) => b.d50)) - 1 + Math.exp(-rate * 0.05))
      ).toBeLessThan(0.05);
      expect(
        Math.abs(
          mean(band.map((b) => b.c80)) -
            10 * Math.log10(Math.exp(rate * 0.08) - 1)
        )
      ).toBeLessThan(0.7);
      expect(Math.abs(mean(band.map((b) => b.ts)) - 1 / rate)).toBeLessThan(
        0.004
      );
    }
    const index =
      Array.from({ length: 14 }, (_, i) => {
        const m = 1 / Math.hypot(1, (2 * Math.PI * 0.63 * 2 ** (i / 3)) / rate);
        return (
          (Math.min(15, Math.max(-15, 10 * Math.log10(m / (1 - m)))) + 15) / 30
        );
      }).reduce((a, b) => a + b) / 14;
    // Every band decays alike, so the band weights add up to one.
    expect(Math.abs(mean(runs.map((r) => r.sti ?? 0)) - index)).toBeLessThan(
      0.02
    );
    expect(clarity(decaying(t60), fs, 4000).sti).toBeNull();
  });

  it("keeps the decay of one octave apart from its neighbours", () => {
    const ir = Float64Array.from({ length: fs * 2 }, (_, i) => {
      const t = i / fs;
      return (
        10 ** ((-3 * t) / 1.2) * Math.sin(2 * Math.PI * 63 * t) +
        10 ** ((-3 * t) / 0.3) * Math.sin(2 * Math.PI * 250 * t)
      );
    });
    const { decay } = analyzeImpulse(ir, fs);
    expect(at(decay, 63).t30).toBeCloseTo(1.2, 1);
    expect(at(decay, 250).edt).toBeCloseTo(0.3, 1);
  });

  it("lists the reflections that stand out of the first 50 ms", () => {
    const ir = new Float64Array(fs);
    ir[1000] = 1;
    ir[1000 + 240] = 0.5;
    ir[1000 + 590] = -0.25;
    ir[1000 + 4000] = 0.9;
    const found = reflections(earlyResponse(ir, fs));
    expect(found.slice(0, 2).map((r) => Math.round(r.seconds * fs))).toEqual([
      240, 590,
    ]);
    expect(found[0].db).toBeCloseTo(-6, 0);
    expect(found[1].db).toBeCloseTo(-12, 0);
    expect(found.every((r) => r.seconds < 0.05)).toBe(true);
  });

  it("separates the delay of a resonance from an all-pass delay", () => {
    // A resonance at 50 Hz is minimum phase: all of its delay belongs to its level.
    const resonant = Float64Array.from({ length: fs * 2 }, (_, i) =>
      i < 1000
        ? 0
        : (i === 1000 ? 1 : 0) +
          0.004 *
            Math.exp(-20 * ((i - 1000) / fs)) *
            Math.sin((2 * Math.PI * 50 * (i - 1000)) / fs)
    );
    const own = groupDelay(resonant, fs, 1000, 25, 10000);
    expect(at(own, 50).delay).toBeGreaterThan(0.02);
    expect(Math.abs(at(own, 50).excess)).toBeLessThan(0.002);
    const late = groupDelay(resonant, fs, 1000 - 480, 25, 10000);
    expect(at(late, 50).excess - at(own, 50).excess).toBeCloseTo(0.01, 4);
    expect(at(late, 2000).excess).toBeCloseTo(0.01, 4);
  });

  it("shows a lone impulse at the level of its frequency response, and a mode at its own frequency", () => {
    const ir = new Float64Array(fs * 2);
    ir[4800] = 0.5;
    const map = spectrogram(ir, fs, 4800, 20, 20000);
    const cell = (hz: number, seconds: number) => {
      const row = map.hz.indexOf(
          at(
            map.hz.map((h) => ({ hz: h })),
            hz
          ).hz
        ),
        column = map.seconds.findIndex((t) => Math.abs(t - seconds) < 1e-9);
      return map.levels[row * map.seconds.length + column];
    };
    expect(map.levels.length).toBe(map.hz.length * map.seconds.length);
    for (const hz of [30, 100, 500, 4000, 16000])
      expect(Math.abs(cell(hz, 0) - 20 * Math.log10(0.5))).toBeLessThan(1);
    expect(cell(1000, 0.05)).toBeLessThan(-80);
    for (let i = 4800; i < ir.length; i++)
      ir[i] += 0.01 * Math.sin((2 * Math.PI * 63 * (i - 4800)) / fs);
    const ringing = spectrogram(ir, fs, 4800, 20, 20000),
      row = (hz: number) =>
        ringing.hz.indexOf(
          at(
            ringing.hz.map((h) => ({ hz: h })),
            hz
          ).hz
        ) * ringing.seconds.length;
    expect(ringing.levels[row(63) + 60]).toBeGreaterThan(
      ringing.levels[row(90) + 60] + 20
    );
  });

  it("does not need a power of two from its callers", () => {
    expect(fft(new Float64Array(100)).real.length).toBe(128);
  });
});
