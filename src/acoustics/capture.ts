import { captureTabId, getLocal, putLocal } from "./local";
import { native } from "./native";
import type { LocalCapture, MeasurementContext } from "./types";

export interface MicrophoneInput {
  id: string;
  name: string;
  kind: "builtin" | "usb" | "other";
  channels: number;
}

/** What iOS opened. */
export interface OpenInput {
  name: string;
  kind: MicrophoneInput["kind"];
  channels: number;
  sampleRate: number;
  gain?: number;
}

export const microphoneInputs = () => native<MicrophoneInput[]>("mic.inputs");

/** An audio interface is plugged in for a reason; otherwise the iPhone's own microphone does. */
export const preferredInput = (inputs: MicrophoneInput[], wanted: string) =>
  inputs.find((i) => i.id === wanted) ??
  inputs.find((i) => i.kind === "usb") ??
  inputs[0];

const cancellation = () => new Error("マイク入力を停止しました");
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function decodeSamples(base64: string) {
  const text = atob(base64),
    bytes = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) bytes[i] = text.charCodeAt(i);
  return new Float32Array(bytes.buffer);
}

/** One channel of the microphone, in the measurement mode of iOS. Only one session can be open. */
export class InputSession {
  private running?: Promise<void>;
  private closing = false;
  private onSamples: (samples: Float32Array<ArrayBuffer>) => void;
  private onFault: (reason: string) => void;
  constructor(
    onSamples: (samples: Float32Array<ArrayBuffer>) => void,
    onFault: (reason: string) => void
  ) {
    this.onSamples = onSamples;
    this.onFault = onFault;
  }
  async start(input: string, channel: number): Promise<OpenInput> {
    const info = await native<OpenInput>("mic.start", { input, channel });
    if (this.closing) {
      await native("mic.stop");
      throw cancellation();
    }
    this.running = this.read();
    return info;
  }
  private async read() {
    try {
      while (!this.closing) {
        await wait(150);
        await this.take();
      }
    } catch (error) {
      this.closing = true;
      await native("mic.stop").catch(() => {});
      this.onFault(error instanceof Error ? error.message : String(error));
    }
  }
  private async take() {
    const { samples, fault } = await native<{
      samples: string;
      fault?: string;
    }>("mic.read");
    if (samples) this.onSamples(decodeSamples(samples));
    if (fault) throw new Error(fault);
  }
  /** Ends once every recorded sample has been delivered. */
  async stop() {
    if (this.closing) {
      await this.running;
      return;
    }
    this.closing = true;
    if (!this.running) return;
    await this.running;
    await this.take().catch(() => {});
    await native("mic.stop").catch(() => {});
  }
}

export interface Level {
  peakDBFS: number;
  rmsDBFS: number;
}

export function levelOf(samples: Float32Array): Level {
  let peak = 0,
    energy = 0;
  for (const x of samples) {
    peak = Math.max(peak, Math.abs(x));
    energy += x * x;
  }
  return {
    peakDBFS: 20 * Math.log10(Math.max(peak, 1e-8)),
    rmsDBFS: 10 * Math.log10(Math.max(energy / (samples.length || 1), 1e-16)),
  };
}

const LIMIT_SECONDS = 120;

/** Records one channel into this device's storage. */
export class Recorder {
  private input?: InputSession;
  private capture?: LocalCapture;
  private saving = Promise.resolve();
  private fault?: string;
  private completion?: Promise<LocalCapture | undefined>;
  private onLevel: (level: Level) => void;
  private onInterrupted: (reason: string) => void;
  constructor(
    onLevel: (level: Level) => void,
    onInterrupted: (reason: string) => void
  ) {
    this.onLevel = onLevel;
    this.onInterrupted = onInterrupted;
  }
  async start(
    context: MeasurementContext,
    inputId: string,
    options: { channel: number; purpose: "sweep" | "ambient" }
  ): Promise<LocalCapture> {
    if (this.input) throw new Error("録音中です");
    this.completion = undefined;
    this.fault = undefined;
    this.saving = Promise.resolve();
    const input = new InputSession(
      (samples) => this.add(samples),
      (reason) => this.interrupt(reason)
    );
    this.input = input;
    try {
      const info = await input.start(inputId, options.channel);
      const capture: LocalCapture = {
        ownerTabId: captureTabId(),
        purpose: options.purpose,
        id: crypto.randomUUID(),
        createdAt: new Date().toISOString(),
        context: {
          ...structuredClone(context),
          input: {
            deviceId: inputId,
            label: info.name,
            channel: options.channel,
            channelCount: info.channels,
            sampleRate: info.sampleRate,
            gain: info.gain,
          },
        },
        sampleRate: info.sampleRate,
        frames: 0,
        chunkCount: 0,
        status: "recording",
      };
      this.capture = capture;
      await putLocal("captures", capture.id, structuredClone(capture));
      return structuredClone(capture);
    } catch (error) {
      this.input = undefined;
      this.capture = undefined;
      await input.stop();
      throw error;
    }
  }
  private add(samples: Float32Array<ArrayBuffer>) {
    const capture = this.capture;
    if (!capture || !samples.length || this.fault) return;
    const level = levelOf(samples);
    this.onLevel(level);
    capture.frames += samples.length;
    const key = `${capture.id}:${capture.chunkCount++}`,
      snapshot = structuredClone(capture);
    this.saving = this.saving
      .then(async () => {
        await putLocal("chunks", key, samples.buffer);
        await putLocal("captures", snapshot.id, snapshot);
      })
      .catch(() => this.interrupt("録音を端末に保存できませんでした"));
    // Full scale is 1.0; a clipped sweep cannot be repaired afterwards.
    if (level.peakDBFS > -0.01)
      this.interrupt("録音が音割れしました。入力ゲインか音量を下げてください");
    else if (capture.frames >= capture.sampleRate * LIMIT_SECONDS)
      this.interrupt(`録音の上限（${LIMIT_SECONDS}秒）に達しました`);
  }
  private interrupt(reason: string) {
    if (this.fault || this.completion) return;
    this.fault = reason;
    this.onInterrupted(reason);
    void this.stop();
  }
  /** The finished recording, or undefined when none was started. Give a `reason` when it was cut short. */
  stop(reason?: string): Promise<LocalCapture | undefined> {
    this.fault ??= reason;
    this.completion ??= this.finish();
    return this.completion;
  }
  private async finish() {
    await this.input?.stop();
    await this.saving;
    const capture = this.capture;
    this.input = undefined;
    this.capture = undefined;
    if (!capture) return undefined;
    this.fault ??= capture.frames === 0 ? "録音データがありません" : undefined;
    const result: LocalCapture = {
      ...capture,
      status: this.fault ? "interrupted" : "complete",
      reason: this.fault,
    };
    await putLocal("captures", result.id, result);
    return result;
  }
}

/** A mono WAV of 32-bit floats. */
export function encodeWav(
  sampleRate: number,
  parts: BlobPart[],
  frames: number
) {
  const view = new DataView(new ArrayBuffer(44)),
    bytes = frames * 4;
  const label = (offset: number, s: string) =>
    [...s].forEach((c, i) => {
      view.setUint8(offset + i, c.charCodeAt(0));
    });
  label(0, "RIFF");
  view.setUint32(4, 36 + bytes, true);
  label(8, "WAVE");
  label(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 3, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 4, true);
  view.setUint16(32, 4, true);
  view.setUint16(34, 32, true);
  label(36, "data");
  view.setUint32(40, bytes, true);
  return new Blob([view.buffer, ...parts], { type: "audio/wav" });
}

export async function captureWav(capture: LocalCapture): Promise<Blob> {
  const parts: BlobPart[] = [];
  for (let i = 0; i < capture.chunkCount; i++) {
    const chunk = await getLocal<ArrayBuffer>("chunks", `${capture.id}:${i}`);
    if (!chunk) throw new Error(`録音の${i + 1}番目の部分がありません`);
    parts.push(chunk);
  }
  return encodeWav(capture.sampleRate, parts, capture.frames);
}
