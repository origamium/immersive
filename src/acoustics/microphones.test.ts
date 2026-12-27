import { describe, expect, it } from "vitest";
import { eqSuggestions } from "./analysis";
import { initialContext } from "./defaults";
import { microphoneQuality } from "./microphones";
import type { AnalysisResult } from "./types";

const result = (): AnalysisResult => ({
  schemaVersion: 1,
  id: "a",
  sessionId: "s",
  createdAt: "",
  version: "old-worker",
  source: "sweep",
  title: "SM58",
  context: {
    ...initialContext(),
    calibration: {
      name: "on-axis",
      sha256: "test",
      orientation: "0",
      points: [
        { hz: 20, db: 0 },
        { hz: 20000, db: 0 },
      ],
    },
  },
  response: [
    { hz: 20, db: 0 },
    { hz: 80, db: 9 },
    { hz: 300, db: 0 },
  ],
  quality: {
    level: "verified",
    reasons: [],
    snrDB: 45,
    driftPPM: 2,
    clippedSamples: 0,
  },
  delaySeconds: null,
  rawArtifactId: null,
});
describe("microphone-specific measurement limits", () => {
  it("downgrades old SM58 results even with a calibration file", () => {
    const r = result();
    expect(microphoneQuality(r).quality.level).toBe("relative");
    expect(r.quality.level).toBe("verified"); // no mutation of archived data
    expect(microphoneQuality(microphoneQuality(r)).quality.reasons).toEqual(
      microphoneQuality(r).quality.reasons
    );
  });
  it("never promotes invalid data and recognizes legacy model names", () => {
    const r = result();
    delete r.context.microphoneProfile;
    r.context.microphone = "Shure SM 58";
    r.quality.level = "invalid";
    expect(microphoneQuality(r).quality.level).toBe("invalid");
    expect(microphoneQuality(r).quality.reasons.join()).toContain("50 Hz");
    r.context.microphone = "calibrated omni";
    expect(microphoneQuality(r)).toBe(r);
  });
  it("leaves EQ suggestions below the microphone's range out", () => {
    const r = result();
    r.response = Array.from({ length: 240 }, (_, i) => {
      const hz = 20 * 2 ** (i / 24);
      return {
        hz,
        db:
          8 * Math.exp(-((Math.log2(hz / 35) * 6) ** 2)) +
          8 * Math.exp(-((Math.log2(hz / 90) * 6) ** 2)),
      };
    });
    expect(eqSuggestions(r).map((p) => Math.round(p.hz / 10))).toEqual([9]);
    r.context.microphoneProfile = "measurement";
    r.context.microphone = "calibrated omni";
    expect(eqSuggestions(r)).toHaveLength(2);
  });
});
