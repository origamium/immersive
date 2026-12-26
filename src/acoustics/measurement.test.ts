import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { initialContext } from "./defaults";
import { analyzeLocalCapture } from "./localAnalysis";
import { runMeasurement } from "./measurement";
import { linkRequest, native, type StimulusRecord } from "./native";
import type { LocalCapture, MeasurementContext } from "./types";

const calls = vi.hoisted(() => ({ start: vi.fn(), stop: vi.fn() }));
vi.mock("./capture", () => ({
  Recorder: class {
    start = calls.start;
    stop = calls.stop;
  },
}));
vi.mock("./localAnalysis", () => ({ analyzeLocalCapture: vi.fn() }));
vi.mock("./local", () => ({ putLocal: vi.fn(async () => {}) }));
vi.mock("../avr/measurement", () => ({ acquireAvr: vi.fn(async () => null) }));
vi.mock("./native", () => ({ linkRequest: vi.fn(), native: vi.fn() }));

const record: StimulusRecord = {
  id: "a".repeat(64),
  filename: "sweep.m4a",
  bytes: 10,
  mediaProfile: "stereo",
  createdAt: "",
  context: initialContext(),
  channelMappingVerified: true,
  validation: {
    markersVerified: true,
    speakers: ["FL"],
    mediaProfile: "stereo",
  },
};

function options() {
  const context = initialContext();
  context.profile.route = "apple-tv";
  context.profile.repeats = 1;
  context.inputGain = "0 dB";
  context.amplifierVolume = "-30 dB";
  return {
    endpoint: "tv",
    context,
    assetId: record.id,
    signal: new AbortController().signal,
    onState: vi.fn(),
    onLevel: vi.fn(),
    onCapture: vi.fn(),
    onResult: vi.fn(),
  };
}

const recorded = (
  context: MeasurementContext,
  status: LocalCapture["status"],
  reason?: string
): LocalCapture => ({
  id: "c1",
  createdAt: "",
  context,
  sampleRate: 48000,
  frames: 4,
  chunkCount: 1,
  status,
  reason,
  purpose: "sweep",
  analysisOwner: "browser",
});

let sent: Record<string, unknown>[];
beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  sent = [];
  vi.mocked(native).mockImplementation((async (op: string) =>
    op === "stimulus.list" ? [record] : undefined) as typeof native);
  vi.mocked(linkRequest).mockImplementation((async (
    _endpoint: string,
    op: string,
    body?: Record<string, unknown>
  ) => {
    if (op === "prepare") sent.push(body ?? {});
    return { ready: true, playing: true };
  }) as typeof linkRequest);
  calls.start.mockImplementation(async (context: MeasurementContext) =>
    recorded(context, "recording")
  );
  let finished: LocalCapture | undefined;
  // Like the real Recorder, a repeated stop returns the first outcome.
  calls.stop.mockImplementation(async (reason?: string) => {
    finished ??= recorded(
      initialContext(),
      reason ? "interrupted" : "complete",
      reason
    );
    return finished;
  });
});
afterEach(() => vi.useRealTimers());

describe("Apple TV measurement", () => {
  it("sends the asset manifest under the keys the TV reads", async () => {
    vi.mocked(analyzeLocalCapture).mockResolvedValue({} as never);
    const running = runMeasurement(options());
    await vi.runAllTimersAsync();
    await running;
    // Keys read by prepareAcoustic in native/AppleTV/AcousticTVApp.swift.
    expect(sent[0]).toMatchObject({
      kind: "acoustic",
      validationOnly: false,
      context: { speakerId: expect.any(String), profile: expect.any(Object) },
      asset: {
        sha256: record.id,
        mediaProfile: "stereo",
        channelMappingVerified: true,
        context: record.context,
        validation: record.validation,
      },
    });
    expect(sent[0].asset).not.toHaveProperty("id");
  });

  it("plays only after the microphone input has settled", async () => {
    vi.mocked(analyzeLocalCapture).mockResolvedValue({} as never);
    const running = runMeasurement(options());
    await vi.advanceTimersByTimeAsync(6900);
    expect(calls.start).toHaveBeenCalledOnce();
    expect(sent).toHaveLength(0);
    await vi.runAllTimersAsync();
    await running;
    expect(sent).toHaveLength(1);
  });

  it("keeps a fully recorded capture re-analysable when analysis fails, and reports the failure", async () => {
    vi.mocked(analyzeLocalCapture).mockRejectedValue(new Error("解析に失敗"));
    const input = options();
    const running = runMeasurement(input).catch((e: Error) => e);
    await vi.runAllTimersAsync();
    expect(await running).toMatchObject({ message: "解析に失敗" });
    expect(input.onCapture.mock.calls.at(-1)?.[0]).toMatchObject({
      status: "complete",
      reason: "解析に失敗",
    });
    expect(input.onState).toHaveBeenLastCalledWith(
      "解析に失敗しました: 解析に失敗"
    );
  });

  it("marks a recording that was cut short as interrupted", async () => {
    vi.mocked(linkRequest).mockImplementation((async (
      _endpoint: string,
      op: string
    ) => {
      if (op === "renew") throw new Error("リースが切れました");
      return { ready: true, playing: true };
    }) as typeof linkRequest);
    const input = options();
    const running = runMeasurement(input).catch((e: Error) => e);
    await vi.runAllTimersAsync();
    await running;
    expect(input.onCapture.mock.calls.at(-1)?.[0]).toMatchObject({
      status: "interrupted",
    });
    expect(input.onState).toHaveBeenLastCalledWith(
      "測定を中断しました: リースが切れました"
    );
  });
});
