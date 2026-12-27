import { strToU8, unzipSync, zipSync } from "fflate";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { initialContext } from "./defaults";
import {
  exportBackup,
  impulseWav,
  observationCSV,
  reportHTML,
  restoreBackup,
  resultCSV,
  resultText,
} from "./export";
import { decodeWav } from "./impulse";
import { sha256 } from "./local";
import type { AmbientObservation, AnalysisResult, LocalCapture } from "./types";

const memory = vi.hoisted(() => new Map<string, unknown>());
vi.mock("./local", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./local")>();
  const list = (store: string) =>
    [...memory.entries()]
      .filter(([key]) => key.startsWith(`${store}:`))
      .map(([, value]) => value);
  return {
    ...actual,
    getLocal: vi.fn(async (store: string, key: string) =>
      memory.get(`${store}:${key}`)
    ),
    putLocal: vi.fn(async (store: string, key: string, value: unknown) => {
      memory.set(`${store}:${key}`, value);
    }),
    saveResult: vi.fn(async ({ impulse, ...result }: AnalysisResult) => {
      memory.set(`results:${result.id}`, result);
      memory.set(`details:${result.id}`, { impulse });
    }),
    localResults: async () => list("results"),
    localCaptures: async () => list("captures"),
    localExperiments: async () => list("experiments"),
    localObservations: async () => list("observations"),
  };
});

function fixture() {
  const context = initialContext();
  context.microphoneProfile = "sm58";
  context.input = {
    deviceId: "ur12",
    label: "Steinberg UR12",
    channel: 1,
    channelCount: 2,
    sampleRate: 48000,
  };
  const capture: LocalCapture = {
    id: crypto.randomUUID(),
    createdAt: new Date().toISOString(),
    context,
    sampleRate: 48000,
    frames: 2,
    chunkCount: 1,
    status: "complete",
    purpose: "ambient",
  };
  const observation: AmbientObservation = {
    schemaVersion: 1,
    id: crypto.randomUUID(),
    createdAt: capture.createdAt,
    context,
    localCaptureId: capture.id,
    durationSeconds: 10,
    sampleRate: 48000,
    spectrumUnit: "dBFS/Hz",
    spectrum: [{ hz: 100, db: -48 }],
    rmsDBFS: -45,
    peakDBFS: -30,
    clippedSamples: 0,
    reasons: ["絶対SPLではありません"],
  };
  const result: AnalysisResult = {
    schemaVersion: 1,
    id: crypto.randomUUID(),
    sessionId: "local",
    createdAt: capture.createdAt,
    version: "test",
    source: "sweep",
    title: "FL",
    context,
    response: [{ hz: 100, db: -10, phase: 90 }],
    quality: {
      level: "relative",
      reasons: [],
      snrDB: 40,
      clippedSamples: 0,
      driftPPM: null,
    },
    delaySeconds: null,
    rawArtifactId: null,
    localCaptureId: capture.id,
  };
  return { capture, observation, result };
}

async function archive(data: unknown, pcm: Record<string, Uint8Array> = {}) {
  const files = { "data.json": strToU8(JSON.stringify(data)), ...pcm };
  const hashes: Record<string, string> = {};
  for (const [path, bytes] of Object.entries(files))
    hashes[path] = await sha256(bytes.slice().buffer);
  return new File(
    [
      zipSync({
        ...files,
        "manifest.json": strToU8(
          JSON.stringify({ version: 1, scope: "this-browser-cache", hashes })
        ),
      }).slice().buffer,
    ],
    "backup.zip"
  );
}

beforeEach(() => memory.clear());
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("local measurement backups", () => {
  const backup = async (withRecordings: boolean) => {
    let blob: Blob | undefined;
    vi.spyOn(URL, "createObjectURL").mockImplementation((value) => {
      blob = value as Blob;
      return "blob:backup";
    });
    vi.stubGlobal("document", { createElement: () => ({ click: vi.fn() }) });
    vi.useFakeTimers();
    await exportBackup(withRecordings);
    if (!blob) throw new Error("Missing backup");
    return new File([blob], "backup.zip");
  };

  it("round trips results with their curves, observations and recordings", async () => {
    const { capture, observation, result } = fixture();
    const pcm = new Float32Array([0.1, -0.1]).buffer,
      details = { impulse: [{ seconds: 0, value: 1 }] };
    memory.set(`captures:${capture.id}`, capture);
    memory.set(`chunks:${capture.id}:0`, pcm);
    memory.set(`observations:${observation.id}`, observation);
    memory.set(`results:${result.id}`, result);
    memory.set(`details:${result.id}`, details);
    memory.set("settings:context", capture.context);
    const file = await backup(true),
      before = new Map(memory);
    memory.clear();
    // The screen decides whether the settings replace those that are there.
    before.delete("settings:context");
    expect(await restoreBackup(file)).toEqual(capture.context);
    expect(memory).toEqual(before);
  });

  it("leaves the recordings out when they are not wanted", async () => {
    const { capture, observation, result } = fixture();
    memory.set(`captures:${capture.id}`, capture);
    memory.set(`chunks:${capture.id}:0`, new ArrayBuffer(8));
    memory.set(`observations:${observation.id}`, observation);
    memory.set(`results:${result.id}`, result);
    const files = unzipSync(
      new Uint8Array(await (await backup(false)).arrayBuffer())
    );
    expect(Object.keys(files).sort()).toEqual(["data.json", "manifest.json"]);
    const file = await backup(false);
    memory.clear();
    await restoreBackup(file);
    expect([...memory.keys()].sort()).toEqual([
      `details:${result.id}`,
      `observations:${observation.id}`,
      `results:${result.id}`,
    ]);
  });

  it("does not write a file that could not be read again", async () => {
    const { capture } = fixture();
    memory.set(`captures:${capture.id}`, { ...capture, chunkCount: 9 });
    // The same bytes nine times: 540 MiB without taking them.
    const chunk = new ArrayBuffer(60 * 1024 * 1024);
    for (let i = 0; i < 9; i++) memory.set(`chunks:${capture.id}:${i}`, chunk);
    await expect(backup(true)).rejects.toThrow("512 MiB");
  });

  it("splits the curves off results from older backups", async () => {
    const { result } = fixture(),
      impulse = [{ seconds: 0, value: 1 }];
    await restoreBackup(
      await archive({
        version: 2,
        results: [{ ...result, impulse }],
        captures: [],
        experiments: [],
        observations: [],
      })
    );
    expect(memory.get(`results:${result.id}`)).toEqual(result);
    expect(memory.get(`details:${result.id}`)).toEqual({ impulse });
  });

  it("restores v1 data and preserves existing immutable IDs", async () => {
    const { capture } = fixture();
    capture.status = "recording";
    const file = await archive(
      { version: 1, results: [], captures: [capture], experiments: [] },
      { [`pcm/${capture.id}/0.f32`]: new Uint8Array(8) }
    );
    await restoreBackup(file);
    expect(memory.get(`captures:${capture.id}`)).toMatchObject({
      status: "interrupted",
    });
    const existing = { ...capture, reason: "Existing recording" };
    memory.set(`captures:${capture.id}`, existing);
    await restoreBackup(file);
    expect(memory.get(`captures:${capture.id}`)).toEqual(existing);
    expect(
      [...memory.keys()].some((key) => key.startsWith("observations:"))
    ).toBe(false);
  });

  it("rejects invalid observations and missing PCM before any writes", async () => {
    const { capture, observation } = fixture();
    for (const invalid of [
      { ...observation, rmsDBFS: null },
      { ...observation, localCaptureId: "../data" },
      { ...observation, spectrum: [{ hz: 30000, db: -50 }] },
    ]) {
      const file = await archive(
        {
          version: 2,
          results: [],
          captures: [capture],
          experiments: [],
          observations: [invalid],
        },
        { [`pcm/${capture.id}/0.f32`]: new Uint8Array(8) }
      );
      await expect(restoreBackup(file)).rejects.toThrow("環境音データ");
      expect(memory.size).toBe(0);
    }
    const missing = await archive({
      version: 2,
      results: [],
      captures: [capture],
      experiments: [],
      observations: [observation],
    });
    await expect(restoreBackup(missing)).rejects.toThrow("録音の一部");
    expect(memory.size).toBe(0);
  });

  it("labels ambient spectrum as dBFS/Hz and broadband levels as dBFS", () => {
    const csv = observationCSV(fixture().observation);
    expect(csv).toContain(
      "frequency_hz,power_spectral_density_dbfs_per_hz\n100,-48"
    );
    expect(csv).toContain("# spectrum_unit dBFS/Hz");
    expect(csv).toContain("# rms_dbfs -45");
    expect(csv).toContain("not SPL or transfer response");
    expect(csv).not.toContain("phase_degrees");
  });
});

describe("export boundary", () => {
  it("applies the microphone limitation to stored results on export", () => {
    const { result } = fixture();
    result.quality.level = "verified";
    expect(resultCSV(result)).toContain("# quality relative");
    expect(reportHTML(result)).toContain("SM58は単一指向性");
  });

  it("writes text and WAV that other programs read", async () => {
    expect(resultText(fixture().result)).toMatch(
      /^\* FL\n[\s\S]*\n100\.000 -10\.000 90\.000\n$/
    );
    const wav = decodeWav(
      await impulseWav(Float32Array.of(0, 0.002, -0.001), 48000).arrayBuffer()
    );
    expect([...wav.samples]).toEqual([0, 1, -0.5]);
  });
});
