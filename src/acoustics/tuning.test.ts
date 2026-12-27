import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NOISE_PERIOD } from "./live";
import { native } from "./native";
import { tuneSubwoofer } from "./tuning";

const rate = 48000;
/** What the simulated receiver holds, and the distance at which both loudspeakers are in phase. */
let distance: number, applied: number[], ideal: number, front: number;
/** Periodic noise around 80 Hz from the front loudspeaker, and the same from a subwoofer that is off by some metres. */
function sound(from: number, length: number) {
  const samples = new Float32Array(length);
  for (let bin = 40; bin <= 76; bin++) {
    const hz = (bin * rate) / NOISE_PERIOD,
      shift = (2 * Math.PI * hz * (distance - ideal)) / 343;
    for (let i = 0; i < length; i++) {
      const angle = (2 * Math.PI * bin * (from + i)) / NOISE_PERIOD + bin * bin;
      samples[i] += 0.001 * (Math.sin(angle) + Math.sin(angle + shift));
    }
  }
  return samples;
}

vi.mock("./native", () => ({
  native: vi.fn(),
  linkRequest: vi.fn(async () => ({ ready: true, playing: true })),
}));
vi.mock("./local", () => ({}));
vi.mock("./localAnalysis", () => ({}));
vi.mock("./capture", () => ({
  InputSession: class {
    private timer?: ReturnType<typeof setInterval>;
    private position = 0;
    private onSamples: (samples: Float32Array) => void;
    constructor(onSamples: (samples: Float32Array) => void) {
      this.onSamples = onSamples;
    }
    async start() {
      this.timer = setInterval(() => {
        this.onSamples(sound(this.position, 24000));
        this.position += 24000;
      }, 500);
      return { sampleRate: rate };
    }
    async stop() {
      clearInterval(this.timer);
    }
  },
}));

beforeEach(() => {
  vi.useFakeTimers();
  distance = 3;
  ideal = 4.13;
  front = 2.5;
  applied = [];
  vi.mocked(native).mockImplementation((async (
    op: string,
    body?: { distances?: { SW: number } }
  ) => {
    if (op === "avr.setup")
      return {
        speakers: { SW: { distance }, FL: { distance: front, crossover: 80 } },
        settings: {},
      };
    if (op === "stimulus.make") return { id: "noise" };
    if (op === "avr.apply" && body?.distances) {
      distance = body.distances.SW;
      applied.push(distance);
    }
    return true;
  }) as typeof native);
});
afterEach(() => vi.useRealTimers());

const options = (signal: AbortSignal) => ({
  endpoint: "tv",
  input: "",
  channel: 1,
  speaker: "FL",
  signal,
  onStart: vi.fn(),
  onPoint: vi.fn(),
});

describe("subwoofer distance", () => {
  it("finds where the subwoofer and the front loudspeaker add up, and leaves it set", async () => {
    const input = options(new AbortController().signal),
      run = tuneSubwoofer(input);
    await vi.runAllTimersAsync();
    const { best, before } = await run;
    expect(before).toBe(3);
    expect(Math.abs(best.distance - ideal)).toBeLessThanOrEqual(0.06);
    expect(distance).toBe(best.distance);
    expect(input.onStart).toHaveBeenCalledWith({
      crossover: 80,
      current: 3,
      total: 19,
    });
    expect(input.onPoint).toHaveBeenCalledTimes(19);
  });

  it("tries no distance that the receiver would refuse", async () => {
    distance = 6;
    ideal = 7.5;
    front = 1;
    const run = tuneSubwoofer(options(new AbortController().signal));
    await vi.runAllTimersAsync();
    const { best } = await run;
    expect(Math.max(...applied)).toBeLessThan(7);
    expect(best.distance).toBeGreaterThan(6.6);
  });

  it("puts the old distance back when it is stopped", async () => {
    const controller = new AbortController(),
      run = tuneSubwoofer(options(controller.signal)).catch((e: Error) => e);
    await vi.advanceTimersByTimeAsync(15000);
    expect(applied.length).toBeGreaterThan(1);
    controller.abort();
    await vi.runAllTimersAsync();
    expect(await run).toMatchObject({ name: "AbortError" });
    expect(distance).toBe(3);
  });
});
