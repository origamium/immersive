import { analyzeImpulse, DSP_VERSION, frequencyResponse } from "./dsp";
import type { AnalysisResult, MeasurementContext } from "./types";

/** First channel of a PCM (16/24/32-bit) or IEEE float (32/64-bit) WAV. */
export function decodeWav(bytes: ArrayBuffer): {
  sampleRate: number;
  samples: Float64Array;
} {
  const view = new DataView(bytes);
  const text = (offset: number, length: number) =>
    String.fromCharCode(...new Uint8Array(bytes, offset, length));
  if (bytes.byteLength < 44 || text(0, 4) !== "RIFF" || text(8, 4) !== "WAVE")
    throw new Error("WAVファイルではありません");
  let offset = 12,
    format = 0,
    channels = 0,
    sampleRate = 0,
    bits = 0,
    data: [number, number] | null = null;
  while (offset + 8 <= bytes.byteLength) {
    const id = text(offset, 4),
      size = view.getUint32(offset + 4, true),
      body = offset + 8;
    if (id === "fmt " && size >= 16) {
      format = view.getUint16(body, true);
      channels = view.getUint16(body + 2, true);
      sampleRate = view.getUint32(body + 4, true);
      bits = view.getUint16(body + 14, true);
      if (format === 0xfffe && size >= 26)
        format = view.getUint16(body + 24, true);
    } else if (id === "data") {
      data = [body, Math.min(size, bytes.byteLength - body)];
    }
    offset = body + size + (size % 2);
  }
  if (!data || !channels || !sampleRate || !bits)
    throw new Error("WAVの形式情報がありません");
  const width = bits / 8,
    step = channels * width,
    frames = Math.floor(data[1] / step);
  if (sampleRate < 8000 || sampleRate > 384000)
    throw new Error("サンプルレートが範囲外です");
  if (frames < 1 || frames / sampleRate > 120)
    throw new Error("IRは120秒以下にしてください");
  const read: ((p: number) => number) | undefined =
    format === 1 && bits === 16
      ? (p) => view.getInt16(p, true) / 32768
      : format === 1 && bits === 24
        ? (p) =>
            ((view.getUint8(p) |
              (view.getUint8(p + 1) << 8) |
              (view.getInt8(p + 2) << 16)) as number) / 8388608
        : format === 1 && bits === 32
          ? (p) => view.getInt32(p, true) / 2147483648
          : format === 3 && bits === 32
            ? (p) => view.getFloat32(p, true)
            : format === 3 && bits === 64
              ? (p) => view.getFloat64(p, true)
              : undefined;
  if (!read) throw new Error("このWAVの形式には対応していません");
  const samples = new Float64Array(frames);
  for (let i = 0; i < frames; i++) samples[i] = read(data[0] + i * step);
  return { sampleRate, samples };
}

/** Analyses an imported impulse response on this device. */
export function impulseResult(
  title: string,
  bytes: ArrayBuffer,
  digest: string,
  context: MeasurementContext
): AnalysisResult {
  const { sampleRate, samples } = decodeWav(bytes);
  const { peak, decay, waterfall } = analyzeImpulse(samples, sampleRate);
  const start = Math.max(0, peak - Math.floor(sampleRate * 0.25)),
    end = Math.min(samples.length, peak + Math.floor(sampleRate * 2.5));
  const segment = samples.subarray(start, end);
  const impulse: NonNullable<AnalysisResult["impulse"]> = [],
    stride = Math.max(1, Math.floor(segment.length / 4000));
  for (let i = 0; i < segment.length; i += stride) {
    let top = i;
    for (let j = i + 1; j < Math.min(segment.length, i + stride); j++)
      if (Math.abs(segment[j]) > Math.abs(segment[top])) top = j;
    impulse.push({
      seconds: (start + top - peak) / sampleRate,
      value: segment[top],
    });
  }
  let clipped = 0;
  for (const x of samples) if (Math.abs(x) >= 1) clipped++;
  return {
    schemaVersion: 1,
    id: crypto.randomUUID(),
    sessionId: crypto.randomUUID(),
    createdAt: new Date().toISOString(),
    version: `${DSP_VERSION}+impulse-import`,
    source: "impulse-import",
    title,
    context: structuredClone(context),
    response: frequencyResponse(segment, sampleRate),
    quality: {
      level: clipped ? "invalid" : "relative",
      reasons: [
        "外部IR。原音・時刻基準・入力処理を検証していません。",
        "周波数応答は伝達ゲイン。感度校正値だけで絶対SPLへ変換しません。",
        `SHA-256 ${digest}`,
      ],
      snrDB: null,
      clippedSamples: clipped,
      driftPPM: null,
    },
    impulse,
    decay,
    waterfall,
    delaySeconds: null,
    rawArtifactId: null,
  };
}
