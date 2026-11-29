import { describe, expect, it } from "vitest";
import { initialContext } from "./defaults";
import { decodeWav, impulseResult } from "./impulse";

function wav(samples: number[], rate: number, format: 1 | 3, bits: 16 | 32) {
  const width = bits / 8,
    buffer = new ArrayBuffer(44 + samples.length * width),
    view = new DataView(buffer);
  const label = (o: number, s: string) => {
    for (const [i, c] of [...s].entries())
      view.setUint8(o + i, c.charCodeAt(0));
  };
  label(0, "RIFF");
  view.setUint32(4, 36 + samples.length * width, true);
  label(8, "WAVE");
  label(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, format, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, rate, true);
  view.setUint32(28, rate * width, true);
  view.setUint16(32, width, true);
  view.setUint16(34, bits, true);
  label(36, "data");
  view.setUint32(40, samples.length * width, true);
  for (const [i, x] of samples.entries()) {
    if (format === 3) view.setFloat32(44 + i * 4, x, true);
    else view.setInt16(44 + i * 2, Math.round(x * 32767), true);
  }
  return buffer;
}

describe("impulse import", () => {
  it("decodes PCM and float WAV", () => {
    const pcm = decodeWav(wav([0, 0.5, -0.5], 48000, 1, 16));
    expect(pcm.sampleRate).toBe(48000);
    expect(pcm.samples[1]).toBeCloseTo(0.5, 3);
    expect(decodeWav(wav([0.25], 44100, 3, 32)).samples[0]).toBeCloseTo(
      0.25,
      6
    );
    expect(() => decodeWav(new ArrayBuffer(10))).toThrow(
      "WAVファイルではありません"
    );
  });

  it("analyses a decaying impulse locally", () => {
    const rate = 48000,
      samples = Array.from({ length: rate }, (_, i) =>
        i < 100
          ? 0
          : 0.8 * Math.exp(-(i - 100) / (0.05 * rate)) * Math.sin(i * 1.7)
      );
    const result = impulseResult(
      "ir.wav",
      wav(samples, rate, 3, 32),
      "a".repeat(64),
      initialContext()
    );
    expect(result.source).toBe("impulse-import");
    expect(result.response.length).toBeGreaterThan(100);
    expect(result.decay?.length).toBeGreaterThan(0);
    expect(result.quality.level).toBe("relative");
    expect(result.impulse?.length).toBeGreaterThan(0);
  });
});
