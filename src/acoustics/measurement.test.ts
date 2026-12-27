import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { initialContext } from "./defaults";
import { putLocal } from "./local";
import { analyzeLocalCapture } from "./localAnalysis";
import { type RunOptions, runMeasurement } from "./measurement";
import { linkRequest, native } from "./native";
import type { ReceiverPlaying } from "./receiver";
import type { AnalysisResult, LocalCapture, MeasurementContext } from "./types";

vi.mock("./capture", () => ({
  Recorder: class {
    private capture?: LocalCapture;
    async start(context: MeasurementContext) {
      events.push("record");
      this.capture = {
        id: `c${++recordings}`,
        createdAt: "",
        context: structuredClone(context),
        sampleRate: 48000,
        frames: 4,
        chunkCount: 1,
        status: "recording",
        purpose: "sweep",
      };
    }
    async stop(reason?: string) {
      if (this.capture?.status === "recording")
        this.capture = {
          ...this.capture,
          status: reason ? "interrupted" : "complete",
          reason,
        };
      if (this.capture) stopped.push(this.capture);
      return this.capture;
    }
  },
}));
vi.mock("./localAnalysis", () => ({ analyzeLocalCapture: vi.fn() }));
vi.mock("./local", () => ({ putLocal: vi.fn(async () => {}) }));
vi.mock("./native", () => ({ linkRequest: vi.fn(), native: vi.fn() }));

let events: string[], recordings: number, stopped: LocalCapture[];
/** What the receiver says while a signal plays, `null` without a receiver. */
let playing: ReceiverPlaying | null;
let made: Record<string, unknown>[];
let renewFails: boolean;

const receiver: ReceiverPlaying = {
  on: true,
  muted: false,
  volume: -30,
  source: "Apple TV",
  soundMode: "Direct",
  format: "PCM",
  speakers: [],
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  events = [];
  recordings = 0;
  stopped = [];
  playing = receiver;
  made = [];
  renewFails = false;
  vi.mocked(native).mockImplementation((async (
    op: string,
    body?: Record<string, unknown>
  ) => {
    if (op === "avr.playing") return playing;
    if (op === "avr.setup")
      return { speakers: { FL: { distance: 2.5 } }, settings: { DRC: "オフ" } };
    if (op === "stimulus.make") {
      made.push(body ?? {});
      return { id: `asset-${body?.speaker}` };
    }
    events.push(op);
    return true;
  }) as typeof native);
  vi.mocked(linkRequest).mockImplementation((async (_: string, op: string) => {
    if (op !== "renew") events.push(op);
    else if (renewFails) throw new Error("Apple TVの応答がありません");
    return {
      ready: true,
      playing: true,
      duration: 10,
      atmosCarrier: false,
      output: { name: "HDMI", hdmi: true, channels: 8, sampleRate: 48000 },
    };
  }) as typeof linkRequest);
  vi.mocked(analyzeLocalCapture).mockImplementation(
    async (capture) =>
      ({
        id: `r-${capture.id}`,
        context: capture.context,
        quality: { reasons: [] },
      }) as unknown as AnalysisResult
  );
});
afterEach(() => vi.useRealTimers());

function options(patch: Partial<RunOptions> = {}) {
  const results: AnalysisResult[] = [];
  return {
    results,
    endpoint: { id: "tv", name: "ホームシアター" },
    context: initialContext(),
    speakers: ["FL"],
    input: "ur12",
    channel: 1,
    signal: new AbortController().signal,
    onStep: vi.fn(),
    onLevel: vi.fn(),
    onSignal: vi.fn(),
    onResult: async (r: AnalysisResult) => {
      results.push(r);
    },
    ...patch,
  };
}
/** Kept with the recording, so that a later analysis repeats them. */
const notes = (r: AnalysisResult) => r.context.receiver?.notes ?? [];
const finish = async (run: Promise<string[]>) => {
  const outcome = run.catch((e: Error) => e);
  await vi.runAllTimersAsync();
  return outcome;
};

describe("measurement run", () => {
  it("plays every loudspeaker in the format that carries it and records before the sound starts", async () => {
    playing = { ...receiver, format: "Dolby Atmos" };
    const input = options({ speakers: ["C", "LFE", "TFL"] });
    input.context.profile.repeats = 2;
    expect(await finish(runMeasurement(input))).toEqual([]);
    expect(made.map((m) => [m.speaker, m.format, m.reference])).toEqual([
      ["C", "multiCh", "FL"],
      ["C", "multiCh", "FL"],
      ["LFE", "multiCh", "FL"],
      ["LFE", "multiCh", "FL"],
      ["TFL", "dolbyAtmos", "FL"],
      ["TFL", "dolbyAtmos", "FL"],
    ]);
    expect(made[2].sweep).toMatchObject({ startHz: 15, endHz: 400 });
    expect(events.slice(0, 5)).toEqual([
      "stimulus.push",
      "prepare",
      "record",
      "start",
      "stop",
    ]);
    const contexts = input.results.map((r) => r.context);
    expect(contexts.map((c) => [c.speakerId, c.run?.pass])).toEqual([
      ["C", 1],
      ["C", 2],
      ["LFE", 1],
      ["LFE", 2],
      ["TFL", 1],
      ["TFL", 2],
    ]);
    expect(new Set(contexts.map((c) => c.run?.id)).size).toBe(1);
    expect(contexts[0]).toMatchObject({
      player: "ホームシアター",
      referenceSpeaker: "FL",
      receiver: {
        playing: { format: "Dolby Atmos" },
        setup: { settings: { DRC: "オフ" } },
      },
    });
    expect(input.results.flatMap(notes)).toEqual([]);
  });

  it("stops when a height signal does not arrive as Dolby Atmos", async () => {
    const input = options({ speakers: ["TFL", "FL"] });
    expect(await finish(runMeasurement(input))).toMatchObject({
      message: expect.stringContaining("PCM"),
    });
    expect(stopped.at(-1)?.status).toBe("interrupted");
    expect(events.at(-1)).toBe("stop");
    expect(made).toHaveLength(1);
  });

  it("says when Atmos could not be confirmed, or the mode uses other loudspeakers", async () => {
    playing = null;
    const alone = options({ speakers: ["TRR"] });
    await finish(runMeasurement(alone));
    expect(notes(alone.results[0]).join()).toContain("確認していません");
    playing = { ...receiver, soundMode: "Stereo" };
    const folded = options({ speakers: ["FL", "C"] });
    await finish(runMeasurement(folded));
    expect(notes(folded.results[0])).toEqual([]);
    expect(notes(folded.results[1]).join()).toContain("Stereo");
  });

  it("notes a change of the receiver during the sweep, but not its switch to the new signal", async () => {
    playing = { ...receiver, format: "Unknown" };
    const input = options();
    const run = runMeasurement(input);
    await vi.advanceTimersByTimeAsync(2000);
    playing = receiver;
    await vi.advanceTimersByTimeAsync(4000);
    playing = { ...receiver, volume: -20 };
    await finish(run);
    expect(notes(input.results[0])).toEqual([
      "測定中にAVアンプの状態が変わりました（音量 -30 → -20）",
    ]);
  });

  it("does not start with a receiver that is off or muted", async () => {
    for (const patch of [{ on: false }, { muted: true }]) {
      playing = { ...receiver, ...patch };
      expect(await finish(runMeasurement(options()))).toBeInstanceOf(Error);
    }
    expect(events).toEqual([]);
  });

  it("ends the run when the Apple TV goes away", async () => {
    renewFails = true;
    expect(await finish(runMeasurement(options()))).toMatchObject({
      message: "Apple TVの応答がありません",
    });
    expect(stopped.at(-1)).toMatchObject({
      status: "interrupted",
      reason: "Apple TVの応答がありません",
    });
  });

  it("goes on after a failed analysis and keeps that recording usable", async () => {
    vi.mocked(analyzeLocalCapture).mockRejectedValueOnce(
      new Error("マーカーがありません")
    );
    const input = options({ speakers: ["FL", "FR"] });
    expect(await finish(runMeasurement(input))).toEqual([
      "FL: マーカーがありません",
    ]);
    expect(input.results.map((r) => r.context.speakerId)).toEqual(["FR"]);
    expect(putLocal).toHaveBeenCalledWith(
      "captures",
      "c1",
      expect.objectContaining({
        status: "complete",
        reason: "マーカーがありません",
      })
    );
  });

  it("still analyses what was finished when the user stops the run", async () => {
    const controller = new AbortController(),
      input = options({
        speakers: ["FL", "FR", "C"],
        signal: controller.signal,
      });
    const run = runMeasurement(input);
    await vi.advanceTimersByTimeAsync(12000);
    controller.abort();
    expect(await finish(run)).toMatchObject({ name: "AbortError" });
    expect(input.results.map((r) => r.context.speakerId)).toEqual(["FL"]);
    expect(stopped.at(-1)?.status).toBe("interrupted");
    expect(events.at(-1)).toBe("stop");
  });

  it("records until told when another device plays the signal", async () => {
    let done = () => {};
    const input = options({
      endpoint: null,
      played: new Promise((resolve) => {
        done = resolve;
      }),
    });
    input.context.profile.repeats = 3;
    playing = null;
    const run = runMeasurement(input);
    await vi.advanceTimersByTimeAsync(30000);
    expect(stopped).toEqual([]);
    done();
    expect(await finish(run)).toEqual([]);
    expect(events).toEqual(["record"]);
    expect(input.results).toHaveLength(1);
    expect(input.results[0].context.player).toBeUndefined();
  });
});
