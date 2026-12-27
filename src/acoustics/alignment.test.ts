import { describe, expect, it } from "vitest";
import { alignment } from "./alignment";
import { initialContext } from "./defaults";
import type { AnalysisResult } from "./types";

function result(
  speakerId: string,
  db: number,
  delaySeconds: number | null,
  polarity: 1 | -1 | null = 1
): AnalysisResult {
  return {
    schemaVersion: 1,
    id: speakerId,
    sessionId: "",
    createdAt: "",
    version: "",
    source: "sweep",
    title: "",
    context: {
      ...initialContext(),
      speakerId,
      receiver: {
        setup: {
          speakers: {
            FL: { distance: 2.5, level: 0 },
            C: { distance: 2.2, level: -1.5 },
            SW: { distance: 3, level: 11 },
            FHL: { distance: 2.8, level: 1 },
          },
          settings: {},
        },
      },
    },
    response: Array.from({ length: 100 }, (_, i) => ({
      hz: 20 * 2 ** (i / 10),
      db,
    })),
    quality: {
      level: "relative",
      reasons: [],
      snrDB: 50,
      clippedSamples: 0,
      driftPPM: 0,
    },
    delaySeconds,
    polarity,
    rawArtifactId: null,
  };
}

describe("speaker alignment", () => {
  it("turns arrival and level differences into receiver settings", () => {
    const rows = alignment([
      result("FL", -20, 0.0001),
      result("C", -18.3, 0.0011, -1),
      result("TFL", -21, -0.0003),
    ]);
    const [fl, c, tfl] = rows;
    expect(fl).toMatchObject({ late: 0, louder: 0, distance: 2.5, level: 0 });
    // 1 ms late at 20 °C is 34.3 cm: the receiver must hear about a farther loudspeaker.
    expect(c.late).toBeCloseTo(0.001);
    expect(c.distance).toBeCloseTo(2.54, 2);
    expect(c.level).toBeCloseTo(-3);
    expect(c.inverted).toBe(true);
    expect(tfl).toMatchObject({ channel: "FHL", inverted: false });
    expect(tfl.distance).toBeCloseTo(2.66, 2);
    expect(tfl.level).toBe(2);
  });

  it("expects 10 dB more from the LFE channel and stays within the receiver's range", () => {
    const [, sub] = alignment([
      result("FL", -20, 0),
      result("LFE", -14, null, null),
    ]);
    expect(sub).toMatchObject({ channel: "SW", late: null, louder: -4 });
    expect(sub.distance).toBeUndefined();
    expect(sub.level).toBe(12);
  });

  it("suggests nothing for height signals that six loudspeakers share", () => {
    const results = [result("FL", -20, 0), result("TFL", -25, 0.002)];
    for (const r of results)
      Object.assign(r.context.receiver?.setup?.speakers ?? {}, { TML: {} });
    const [, tfl] = alignment(results);
    expect(tfl).toMatchObject({ channel: "FHL", shared: true });
    expect(tfl.late).toBeCloseTo(0.002);
    expect([tfl.distance, tfl.level]).toEqual([undefined, undefined]);
  });

  it("averages passes and ignores unusable ones", () => {
    const bad = result("C", 0, 0.5);
    bad.quality.level = "invalid";
    const rows = alignment([
      result("FL", -20, 0),
      result("C", -20, 0.001),
      result("C", -20, 0.003),
      bad,
    ]);
    expect(rows).toHaveLength(2);
    expect(rows[1].late).toBeCloseTo(0.002);
  });
});
