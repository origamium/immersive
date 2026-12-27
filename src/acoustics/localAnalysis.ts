import type { AnalysisRequest } from "./analysis.worker";
import type { analyzeAmbient } from "./dsp";
import { getLocal } from "./local";
import type { AnalysisResult, LocalCapture } from "./types";

/** Assemble a copy: transferring it to the Worker never detaches the saved PCM. */
export async function readCaptureSamples(
  capture: LocalCapture,
  signal: AbortSignal
): Promise<Float32Array> {
  signal.throwIfAborted();
  if (!["complete", "uploaded"].includes(capture.status))
    throw new Error("中断した録音は解析できません");
  if (
    ![44100, 48000].includes(capture.sampleRate) ||
    !Number.isSafeInteger(capture.frames) ||
    capture.frames <= 0 ||
    capture.frames > capture.sampleRate * 120 ||
    !Number.isSafeInteger(capture.chunkCount) ||
    capture.chunkCount <= 0
  )
    throw new Error("この録音は解析できる形式ではありません");
  const samples = new Float32Array(capture.frames);
  let position = 0;
  for (let i = 0; i < capture.chunkCount; i++) {
    signal.throwIfAborted();
    const chunk = await getLocal<ArrayBuffer>("chunks", `${capture.id}:${i}`);
    if (
      !(chunk instanceof ArrayBuffer) ||
      chunk.byteLength === 0 ||
      chunk.byteLength % 4 !== 0
    )
      throw new Error("録音の一部が欠落しています");
    const values = new Float32Array(chunk);
    if (position + values.length > samples.length)
      throw new Error("録音の一部が欠落しています");
    samples.set(values, position);
    position += values.length;
  }
  signal.throwIfAborted();
  if (position !== capture.frames)
    throw new Error("録音の一部が欠落しています");
  return samples;
}

async function runWorker<T>(
  capture: LocalCapture,
  mode: AnalysisRequest["mode"],
  signal: AbortSignal,
  onProgress?: (s: string) => void
): Promise<T> {
  onProgress?.("録音を読み込んでいます");
  const samples = await readCaptureSamples(capture, signal);
  signal.throwIfAborted();
  return new Promise<T>((resolve, reject) => {
    const worker = new Worker(
      new URL("./analysis.worker.ts", import.meta.url),
      { type: "module" }
    );
    const cleanup = () => {
      signal.removeEventListener("abort", abort);
      worker.terminate();
    };
    const abort = () => {
      cleanup();
      reject(
        signal.reason ?? new DOMException("解析を中止しました", "AbortError")
      );
    };
    signal.addEventListener("abort", abort, { once: true });
    worker.onerror = () => {
      cleanup();
      reject(new Error("解析が途中で止まりました。録音は残っています"));
    };
    worker.onmessageerror = () => {
      cleanup();
      reject(new Error("解析が途中で止まりました。録音は残っています"));
    };
    worker.onmessage = ({ data }) => {
      if (data.type === "progress") {
        onProgress?.(data.message);
        return;
      }
      cleanup();
      if (data.type === "result") resolve(data.result);
      else reject(new Error(data.message || "解析できませんでした"));
    };
    if (signal.aborted) {
      abort();
      return;
    }
    const request: AnalysisRequest = {
      mode,
      samples,
      sampleRate: capture.sampleRate,
      context: capture.context,
    };
    try {
      worker.postMessage(request, [samples.buffer]);
    } catch (error) {
      cleanup();
      reject(error);
    }
  });
}

export async function analyzeLocalCapture(
  capture: LocalCapture,
  signal: AbortSignal,
  onProgress?: (s: string) => void
): Promise<AnalysisResult> {
  if (capture.purpose && capture.purpose !== "sweep")
    throw new Error("この録音はスイープ測定ではありません");
  const result = await runWorker<AnalysisResult>(
    capture,
    "sweep",
    signal,
    onProgress
  );
  result.quality.reasons.push(...(capture.context.receiver?.notes ?? []));
  result.localCaptureId = capture.id;
  result.sessionId = capture.id;
  return result;
}

export function analyzeLocalAmbientCapture(
  capture: LocalCapture,
  signal: AbortSignal,
  onProgress?: (s: string) => void
): Promise<ReturnType<typeof analyzeAmbient>> {
  if (capture.purpose && capture.purpose !== "ambient")
    return Promise.reject(new Error("この録音は暗騒音の測定ではありません"));
  return runWorker(capture, "ambient", signal, onProgress);
}

/** The whole impulse response of a sweep, for export or another time window. `zero` is the arrival of the timing marker. */
export function impulseOf(
  capture: LocalCapture,
  signal: AbortSignal
): Promise<{ samples: Float32Array<ArrayBuffer>; zero: number }> {
  return runWorker(capture, "impulse", signal);
}
