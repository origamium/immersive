import { analyzeAmbient, analyzeSweep, recoverImpulse } from "./dsp";
import type { MeasurementContext } from "./types";

export interface AnalysisRequest {
  mode: "sweep" | "ambient" | "impulse";
  samples: Float32Array;
  sampleRate: number;
  context: MeasurementContext;
}

// This module runs only inside a dedicated Worker. Keep its DOM-free DSP import
// independent so Vitest can exercise precisely the same algorithms.
self.onmessage = ({ data }: MessageEvent<AnalysisRequest>) => {
  try {
    const { mode, samples, sampleRate, context } = data;
    let result: unknown;
    if (mode === "ambient") result = analyzeAmbient(samples, sampleRate);
    else if (mode === "impulse") {
      const { ir, preRoll } = recoverImpulse(samples, {
        ...context.profile,
        sampleRate,
      });
      result = { samples: Float32Array.from(ir), zero: preRoll };
    } else
      result = analyzeSweep(samples, sampleRate, context, (message) =>
        self.postMessage({ type: "progress", message })
      );
    self.postMessage({ type: "result", result });
  } catch (error) {
    self.postMessage({
      type: "error",
      message: error instanceof Error ? error.message : "解析できませんでした",
    });
  }
};
