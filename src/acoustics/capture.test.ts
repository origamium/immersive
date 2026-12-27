import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { captureWav, preferredInput, Recorder } from "./capture";
import { initialContext } from "./defaults";
import { decodeWav } from "./impulse";
import { getLocal, putLocal } from "./local";
import { native } from "./native";

vi.mock("./local", () => ({
  captureTabId: () => "test-tab",
  putLocal: vi.fn(async () => {}),
  getLocal: vi.fn(),
}));
vi.mock("./native", () => ({ native: vi.fn() }));

const encode = (samples: number[]) =>
  btoa(
    String.fromCharCode(...new Uint8Array(Float32Array.from(samples).buffer))
  );
/** What each `mic.read` answers, one after another; silence afterwards. */
let reads: { samples: number[]; fault?: string }[];
let ops: string[];
beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  reads = [];
  ops = [];
  vi.mocked(native).mockImplementation((async (op: string) => {
    ops.push(op);
    if (op === "mic.start")
      return {
        name: "Steinberg UR12",
        kind: "usb",
        channels: 2,
        sampleRate: 48000,
      };
    if (op !== "mic.read") return true;
    const next = reads.shift() ?? { samples: [] };
    return { ...next, samples: encode(next.samples) };
  }) as typeof native);
});
afterEach(() => vi.useRealTimers());

const chunks = () =>
  vi
    .mocked(putLocal)
    .mock.calls.filter(([store]) => store === "chunks")
    .map(([, key, value]) => [
      key.split(":")[1],
      ...new Float32Array(value as ArrayBuffer),
    ]);
const start = (recorder: Recorder) =>
  recorder.start(initialContext(), "ur12", { channel: 2, purpose: "sweep" });

describe("recording", () => {
  it("stores every sample in order, including those that arrive after stop", async () => {
    reads = [
      { samples: [0.5, -0.25] },
      { samples: [] },
      { samples: [0.125] },
      { samples: [0.0625] },
    ];
    const level = vi.fn(),
      recorder = new Recorder(level, vi.fn());
    const capture = await start(recorder);
    expect(capture.context.input).toMatchObject({
      deviceId: "ur12",
      label: "Steinberg UR12",
      channel: 2,
      channelCount: 2,
    });
    expect(capture.context.microphone).toBe("SHURE SM58");
    await vi.advanceTimersByTimeAsync(320);
    expect(level.mock.calls[0][0].peakDBFS).toBeCloseTo(-6.02, 2);
    const stopping = recorder.stop();
    await vi.runAllTimersAsync();
    expect(await stopping).toMatchObject({
      status: "complete",
      frames: 4,
      chunkCount: 3,
      sampleRate: 48000,
    });
    expect(chunks()).toEqual([
      ["0", 0.5, -0.25],
      ["1", 0.125],
      ["2", 0.0625],
    ]);
    expect(ops.at(-1)).toBe("mic.stop");
    expect(ops.filter((op) => op === "mic.stop")).toHaveLength(1);
  });

  it("ends by itself when the input clips, and keeps what it has", async () => {
    reads = [{ samples: [0.5] }, { samples: [1] }, { samples: [0.5] }];
    const interrupted = vi.fn(),
      recorder = new Recorder(vi.fn(), interrupted);
    await start(recorder);
    await vi.runAllTimersAsync();
    expect(interrupted).toHaveBeenCalledOnce();
    const capture = await recorder.stop();
    expect(capture).toMatchObject({ status: "interrupted", frames: 2 });
    expect(capture?.reason).toContain("音割れ");
    expect(ops.at(-1)).toBe("mic.stop");
  });

  it("passes on why iOS ended the recording", async () => {
    reads = [{ samples: [0.5] }, { samples: [0.25], fault: "着信" }];
    const interrupted = vi.fn(),
      recorder = new Recorder(vi.fn(), interrupted);
    await start(recorder);
    await vi.runAllTimersAsync();
    expect(interrupted).toHaveBeenCalledWith("着信");
    expect(await recorder.stop()).toMatchObject({
      status: "interrupted",
      reason: "着信",
      frames: 2,
    });
  });

  it("interrupts when the storage is full", async () => {
    vi.mocked(putLocal).mockImplementation(async (store) => {
      if (store === "chunks") throw new Error("quota");
    });
    reads = [{ samples: [0.5] }];
    const interrupted = vi.fn(),
      recorder = new Recorder(vi.fn(), interrupted);
    await start(recorder);
    await vi.runAllTimersAsync();
    expect(interrupted).toHaveBeenCalledWith(expect.stringContaining("保存"));
    expect((await recorder.stop())?.status).toBe("interrupted");
    vi.mocked(putLocal).mockImplementation(async () => {});
  });

  it("releases a microphone that opens after stop", async () => {
    const recorder = new Recorder(vi.fn(), vi.fn());
    const starting = start(recorder).catch((e: Error) => e.message);
    expect(await recorder.stop("停止しました")).toBeUndefined();
    expect(await starting).toContain("停止");
    expect(ops).toEqual(["mic.start", "mic.stop"]);
    expect(putLocal).not.toHaveBeenCalled();
  });

  it("prefers an audio interface to the built-in microphones", () => {
    const inputs = [
      { id: "phone", name: "iPhone", kind: "builtin" as const, channels: 1 },
      { id: "ur12", name: "UR12", kind: "usb" as const, channels: 2 },
    ];
    expect(preferredInput(inputs, "")?.id).toBe("ur12");
    expect(preferredInput(inputs, "phone")?.id).toBe("phone");
    expect(preferredInput([], "phone")).toBeUndefined();
  });

  it("exports the recording as a float WAV", async () => {
    vi.mocked(getLocal).mockImplementation((async (_: string, key: string) =>
      key === "c:0"
        ? Float32Array.of(0.5, -0.5).buffer
        : Float32Array.of(0.25).buffer) as typeof getLocal);
    const wav = await captureWav({
      id: "c",
      createdAt: "",
      context: initialContext(),
      sampleRate: 48000,
      frames: 3,
      chunkCount: 2,
      status: "complete",
    });
    const { sampleRate, samples } = decodeWav(await wav.arrayBuffer());
    expect(sampleRate).toBe(48000);
    expect([...samples]).toEqual([0.5, -0.5, 0.25]);
  });
});
