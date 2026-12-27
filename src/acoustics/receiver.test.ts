import { describe, expect, it } from "vitest";
import {
  describeSignal,
  type ReceiverPlaying,
  type ReceiverSetup,
  receiverChanges,
  receiverChannel,
} from "./receiver";

const playing: ReceiverPlaying = {
  on: true,
  muted: false,
  volume: -30,
  source: "Apple TV",
  soundMode: "Dolby Atmos",
  format: "Dolby Atmos",
  sampleRate: "48 kHz",
  channels: "7.1.4",
  speakers: [],
};

describe("receiver readings", () => {
  it("puts the signal in one line without repeating itself", () => {
    expect(describeSignal(playing)).toBe("Dolby Atmos · 48 kHz · 7.1.4");
    expect(
      describeSignal({
        ...playing,
        format: "Dolby Atmos",
        carrier: "TrueHD",
        soundMode: "Direct",
      })
    ).toBe("Dolby Atmos（TrueHD） · 48 kHz · 7.1.4 · Direct");
  });

  it("names what changed, in words", () => {
    expect(receiverChanges(playing, playing)).toEqual([]);
    expect(
      receiverChanges(playing, { ...playing, volume: -25, muted: true })
    ).toEqual(["音量 -30 → -25", "ミュート オフ → オン"]);
  });

  it("finds a height loudspeaker under the name it hangs by", () => {
    const setup: ReceiverSetup = {
      speakers: { FL: {}, SW: {}, FHL: {}, RHR: {}, SB: {} },
      settings: {},
    };
    expect(receiverChannel("TFL", setup)).toBe("FHL");
    expect(receiverChannel("TRR", setup)).toBe("RHR");
    expect(receiverChannel("LFE", setup)).toBe("SW");
    expect(receiverChannel("SBR", setup)).toBe("SB");
    expect(receiverChannel("C", setup)).toBeUndefined();
  });
});
