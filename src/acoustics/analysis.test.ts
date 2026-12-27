import { describe, expect, it } from "vitest";
import {
  averageResponse,
  bandLevel,
  comparisonWarnings,
  eqSuggestions,
  firstReflections,
  fittedTarget,
  interpolate,
  parseResponse,
  responseDistance,
  roomModes,
  smooth,
  subBehindSeat,
} from "./analysis";
import { initialContext } from "./defaults";
import type { AnalysisResult } from "./types";

const result = (): AnalysisResult => ({
  schemaVersion: 1,
  id: "a",
  sessionId: "s",
  createdAt: "",
  version: "test",
  title: "test",
  source: "frequency-import",
  context: initialContext(),
  response: [],
  quality: {
    level: "relative",
    reasons: [],
    snrDB: null,
    clippedSamples: 0,
    driftPPM: null,
  },
  delaySeconds: null,
  rawArtifactId: null,
});
describe("measurement methodology", () => {
  it("imports REW-style headers and preserves phase", () => {
    expect(
      parseResponse(
        "* REW export\nFrequency SPL Phase\n20 70 -10\n40,72,15\n80\t71\t30"
      )
    ).toEqual([
      { hz: 20, db: 70, phase: -10 },
      { hz: 40, db: 72, phase: 15 },
      { hz: 80, db: 71, phase: 30 },
    ]);
  });
  it("rejects non-finite, duplicate, truncated and malformed data", () => {
    for (const text of [
      "20 30\n20 40\n40 50",
      "20 30\n40 NaN\n80 40",
      "20 30\n40 40",
      "20 30\n40 40\ninvalid",
    ])
      expect(() => parseResponse(text)).toThrow();
  });
  it("interpolates on a logarithmic axis without extrapolating", () => {
    const p = [
      { hz: 20, db: 0 },
      { hz: 80, db: 10 },
    ];
    expect(interpolate(p, 40)).toBeCloseTo(5);
    expect(interpolate(p, 10)).toBeNull();
    expect(interpolate(p, 80)).toBeCloseTo(10);
  });
  it("preserves flat response through energy smoothing", () => {
    const p = Array.from({ length: 241 }, (_, i) => ({
      hz: 20 * 2 ** (i / 24),
      db: -6,
    }));
    expect(smooth(p, 12).every((x) => Math.abs(x.db + 6) < 1e-10)).toBe(true);
  });
  it("separates overall gain from spectral shape", () => {
    const a = [
        { hz: 20, db: 70 },
        { hz: 20000, db: 70 },
      ],
      b = a.map((p) => ({ ...p, db: p.db + 4 }));
    expect(responseDistance(a, b)?.rms).toBeCloseTo(4);
    expect(responseDistance(a, b)?.shapeRMS).toBeCloseTo(0);
    expect(
      responseDistance(a, [
        { hz: 21, db: 0 },
        { hz: 22, db: 0 },
      ])
    ).toBeNull();
  });
  it("predicts axial modes from physical dimensions and temperature", () => {
    const c = initialContext();
    c.room.width = 343.42 / 100;
    expect(
      roomModes(c.room).find((m) => m.indices === "1,0,0")?.hz
    ).toBeCloseTo(50);
    c.room.height = 0;
    expect(roomModes(c.room)).toEqual([]);
  });
  it("suggests cuts for bass peaks above the mid range, or above a target", () => {
    const r = result();
    expect(eqSuggestions(r)).toEqual([]);
    const peak = (hz: number, at: number, db: number) =>
      db * Math.exp(-((Math.log2(hz / at) * 5) ** 2));
    r.response = Array.from({ length: 480 }, (_, i) => {
      const hz = 20 * 2 ** (i / 48);
      return { hz, db: -30 + peak(hz, 80, 9) + peak(hz, 160, 2) };
    });
    const [cut, ...rest] = eqSuggestions(r);
    expect(rest).toEqual([]);
    expect(cut.hz).toBeGreaterThan(77);
    expect(cut.hz).toBeLessThan(83);
    expect(cut.gainDB).toBeLessThan(-7);
    // Only the shape of a target counts, not its level.
    r.context.profile.target = [20, 20000].map((hz) => ({ hz, db: 75 }));
    expect(eqSuggestions(r)[0].hz).toBe(cut.hz);
    r.context.profile.target = r.response.map((p) => ({ ...p, db: p.db + 75 }));
    expect(eqSuggestions(r)).toEqual([]);
    r.context.profile.target = [];
    r.quality.level = "invalid";
    expect(eqSuggestions(r)).toEqual([]);
  });
  it("measures the peaks of a subwoofer from its own range", () => {
    const r = result();
    r.context.microphoneProfile = "unknown";
    r.context.microphone = "";
    r.context.speakerId = "LFE";
    // 24 dB per octave from 120 Hz on, as the receiver filters the LFE channel.
    r.response = Array.from({ length: 220 }, (_, i) => {
      const hz = 15 * 2 ** (i / 48);
      return {
        hz,
        db:
          -20 -
          10 * Math.log10(1 + (hz / 120) ** 8) +
          8 * Math.exp(-((Math.log2(hz / 45) * 5) ** 2)),
      };
    });
    const [cut, ...rest] = eqSuggestions(r);
    expect(rest).toEqual([]);
    expect(Math.abs(cut.hz - 45)).toBeLessThan(2);
    expect(cut.gainDB).toBeGreaterThan(-8);
    r.context.profile.target = [20, 20000].map((hz) => ({ hz, db: 75 }));
    expect(Math.abs(fittedTarget(r)[0].db + 20)).toBeLessThan(4);
    // A vocal microphone would bend the curve itself.
    r.context.microphoneProfile = "sm58";
    expect(eqSuggestions(r)).toEqual([]);
  });
  it("finds no peaks in a spectrum of whatever was playing", () => {
    const r = result();
    r.source = "noise-average";
    r.response = Array.from({ length: 240 }, (_, i) => ({
      hz: 20 * 2 ** (i / 24),
      db: i === 48 ? 0 : -30,
    }));
    expect(eqSuggestions(r)).toEqual([]);
    r.context.player = "ホームシアター";
    expect(eqSuggestions(r)).toHaveLength(1);
  });
  it("averages sound power, not decibels, over several places", () => {
    const flat = (db: number) => [
      { hz: 100, db },
      { hz: 200, db },
      { hz: 400, db },
    ];
    const mean = averageResponse([flat(0), flat(-100), flat(0).slice(0, 2)]);
    expect(mean.map((p) => p.hz)).toEqual([100, 200]);
    expect(mean[0].db).toBeCloseTo(10 * Math.log10(2 / 3));
    expect(bandLevel(flat(-6), 90, 250)).toBeCloseTo(-6);
    expect(bandLevel(flat(-6), 500, 900)).toBeNull();
  });
  it("finds where on each surface the first reflection happens", () => {
    const room = { ...initialContext().room, width: 4, depth: 6, height: 2.5 };
    const at = Object.fromEntries(
      firstReflections(room, [-1, 1, -2], [0, 1, 1]).map((b) => [b.surface, b])
    );
    // Equal heights: the floor is hit half way, √(10 + 4) − √10 metres later.
    expect(at.床.place).toBe("前の壁から2.5 m、左の壁から1.5 m");
    expect(at.床.seconds).toBeCloseTo(
      (Math.sqrt(14) - Math.sqrt(10)) / 343.42,
      6
    );
    // 1 m from the speaker and 2 m from the seat to the left wall: a third of the way.
    expect(at.左の壁.place).toBe("前の壁から2.0 m、床から1.0 m");
    expect(at.後ろの壁.seconds).toBeCloseTo(
      (Math.hypot(1, 7) - Math.sqrt(10)) / 343.42,
      6
    );
  });
  it("says what was different between two measurements", () => {
    const a = result(),
      b = result();
    expect(comparisonWarnings(a, b)).toEqual([]);
    b.context.position[0] = 0.2;
    b.context.speakerId = "FR";
    b.context.input = {
      deviceId: "ur12",
      label: "UR12",
      channel: 2,
      channelCount: 2,
      sampleRate: 48000,
    };
    const setup = (distance: number, audyssey: string) => ({
      speakers: { FL: { distance, level: 0 } },
      settings: { Audyssey: audyssey },
    });
    a.context.receiver = { setup: setup(2.5, "Reference") };
    b.context.receiver = { setup: setup(2.7, "オフ") };
    const found = comparisonWarnings(a, b);
    expect(found).toContain("スピーカー: FL → FR");
    expect(found).toContain("測定位置が違います");
    expect(found).toContain("マイクの入力が違います");
    expect(found).toContain("Audyssey: Reference → オフ");
    expect(found).toContain("FLの距離: 2.5 → 2.7");
    b.context.receiver = { notes: [] };
    expect(comparisonWarnings(a, b).join()).toContain("片方の測定にしか");
  });
  it("recognises a subwoofer behind the seat and reports the move in a comparison", () => {
    const before = result(),
      after = result();
    const move = (position: [number, number, number]) => {
      after.context.room.speakers = after.context.room.speakers.map((s) =>
        s.id === "LFE" ? { ...s, position } : s
      );
      return subBehindSeat(after.context.room);
    };
    expect(subBehindSeat(before.context.room)).toBe(false);
    expect(comparisonWarnings(before, after).join()).not.toContain("の位置");
    expect(move([0, 0.3, -0.6])).toBe(false);
    expect(move([0, 0.3, 2])).toBe(false);
    expect(move([0.2, 0.3, 0.6])).toBe(true);
    // The front speaker was measured, but bass management still plays through the subwoofer.
    expect(comparisonWarnings(before, after)).toContain(
      "サブウーファーの位置が違います"
    );
  });
});
