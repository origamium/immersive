import { describe, expect, it } from "vitest";
import {
  fractionalBands,
  LiveAnalyzer,
  ncText,
  noiseRating,
  powerSpectrum,
  Tape,
  weightedLevel,
  weightingAt,
} from "./live";

const rate = 48000;
const sine = (hz: number, amplitude: number, length = 32768) =>
  Float32Array.from(
    { length },
    (_, i) => amplitude * Math.sin((2 * Math.PI * hz * i) / rate)
  );

describe("live analysis", () => {
  it("weights frequencies as in IEC 61672", () => {
    for (const [hz, a, c] of [
      [31.5, -39.4, -3],
      [100, -19.1, -0.3],
      [1000, 0, 0],
      [4000, 1, -0.8],
      [16000, -6.6, -8.5],
    ]) {
      expect(Math.abs(weightingAt(hz, "A") - a)).toBeLessThan(0.15);
      expect(Math.abs(weightingAt(hz, "C") - c)).toBeLessThan(0.15);
    }
    expect(weightingAt(63, "Z")).toBe(0);
  });

  it("reads the level of a tone, windowed or not", () => {
    // −20 dBFS peak is −23 dB RMS.
    const windowed = powerSpectrum(sine(1000, 0.1), true);
    expect(weightedLevel(windowed, rate, "Z")).toBeCloseTo(-23.01, 1);
    expect(weightedLevel(windowed, rate, "A")).toBeCloseTo(-23.01, 1);
    // A tone that fits the block needs no window.
    const exact = powerSpectrum(sine((rate / 32768) * 64, 0.1), false);
    expect(weightedLevel(exact, rate, "Z")).toBeCloseTo(-23.01, 2);
  });

  it("gives pink noise the same level in every band", () => {
    const power = Float64Array.from({ length: 16385 }, (_, i) =>
      i ? 1 / i : 0
    );
    for (const fraction of [1, 3, 12]) {
      const bands = fractionalBands(power, rate, fraction, 100, 16000),
        levels = bands.map((b) => 10 * Math.log10(b.power));
      expect(Math.max(...levels) - Math.min(...levels)).toBeLessThan(0.1);
      expect(bands.some((b) => Math.abs(b.hz - 1000) < 1e-6)).toBe(true);
    }
  });

  it("rates background noise by the curve it touches", () => {
    // The published NC-30 curve, and NR 30 worked out from ISO/R 1996.
    expect(noiseRating([57, 48, 41, 35, 31, 29, 28, 27]).nc).toBeCloseTo(30);
    const nr30 = [59.2, 48.1, 39.9, 34, 30, 26.9, 24.7, 22.9];
    expect(noiseRating(nr30).nr).toBeCloseTo(30, 0);
    const quiet = nr30.map((l) => l - 40);
    expect(ncText(noiseRating(quiet).nc)).toBe("NC-15未満");
    const loud = nr30.map((l) => l + 45);
    expect(ncText(noiseRating(loud).nc)).toBe("NC-65超");
  });

  it("keeps the newest samples in order", () => {
    const tape = new Tape(5);
    tape.push(Float32Array.of(1, 2, 3));
    expect(tape.latest(4)).toBeNull();
    tape.push(Float32Array.of(4, 5, 6, 7));
    expect([...(tape.latest(5) ?? [])]).toEqual([3, 4, 5, 6, 7]);
    tape.push(Float32Array.from({ length: 12 }, (_, i) => i));
    expect([...(tape.latest(3) ?? [])]).toEqual([9, 10, 11]);
  });

  it("follows a sound as a level meter does", () => {
    const live = new LiveAnalyzer(rate),
      tone = sine(1000, 0.1, rate * 3);
    // In uneven portions, as they come from the microphone.
    for (let i = 0; i < tone.length; i += 7001)
      live.push(tone.subarray(i, i + 7001));
    for (const curve of ["A", "C", "Z"] as const) {
      const { fast, slow, mean, max } = live.loudness(curve);
      for (const level of [fast, slow, mean, max])
        expect(level).toBeCloseTo(-23.01, 1);
    }
    const loudest = live.bands(3).reduce((a, b) => (b.db > a.db ? b : a));
    expect(loudest.hz).toBeCloseTo(1000);
    expect(loudest.db).toBeCloseTo(-23.01, 1);
    expect(live.octaves()).toHaveLength(8);
    expect(live.octaves()[4]).toBeCloseTo(-23.01, 1);
    // One second of silence: the fast reading has gone, the slow one only fallen by about 4 dB.
    live.push(new Float32Array(rate));
    const after = live.loudness("A");
    expect(after.fast).toBeLessThan(-50);
    expect(after.slow).toBeGreaterThan(-29);
    expect(after.slow).toBeLessThan(-26);
    expect(after.max).toBeCloseTo(-23.01, 1);
    expect(after.mean).toBeCloseTo(-23.01 + 10 * Math.log10(3 / 4), 0);
    live.reset();
    expect(live.bands(3)).toEqual([]);
    expect(live.loudness("A").max).toBeLessThan(-150);
  });
});
