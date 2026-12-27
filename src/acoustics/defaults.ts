import type { MeasurementContext, Point3, RoomModel } from "./types";

const bed: [id: string, label: string, position: Point3][] = [
  ["FL", "フロント左", [-1.3, 1.2, -2]],
  ["FR", "フロント右", [1.3, 1.2, -2]],
  ["C", "センター", [0, 0.7, -2]],
  ["LFE", "サブウーファー", [-1.5, 0.3, -2]],
  ["SL", "サラウンド左", [-1.8, 1.2, 0.5]],
  ["SR", "サラウンド右", [1.8, 1.2, 0.5]],
  ["SBL", "サラウンドバック左", [-1.3, 1.2, 2]],
  ["SBR", "サラウンドバック右", [1.3, 1.2, 2]],
  ["TFL", "高さ前左", [-1.3, 2.4, -1.6]],
  ["TFR", "高さ前右", [1.3, 2.4, -1.6]],
  ["TML", "高さ中央左", [-1.3, 2.4, 0]],
  ["TMR", "高さ中央右", [1.3, 2.4, 0]],
  ["TRL", "高さ後ろ左", [-1.3, 2.4, 1.6]],
  ["TRR", "高さ後ろ右", [1.3, 2.4, 1.6]],
];

/** The channel is called LFE, the loudspeaker on it SW, as on a receiver. */
export const speakerName = (id: string) => (id === "LFE" ? "SW" : id);

export const defaultRoom: RoomModel = {
  name: "リスニングルーム",
  width: 4,
  depth: 6,
  height: 2.5,
  temperature: 20,
  listener: [0, 1.2, 0],
  speakers: bed.map(([id, label, position]) => ({ id, label, position })),
};

export function initialContext(): MeasurementContext {
  return {
    room: structuredClone(defaultRoom),
    profile: {
      sampleRate: 48000,
      amplitudeDBFS: -30,
      sweepSeconds: 10,
      startHz: 20,
      endHz: 20000,
      repeats: 1,
      target: [],
    },
    speakerId: "FL",
    position: [0, 1.2, 0],
    positionName: "リスニング位置",
    orientation: "",
    microphone: "SHURE SM58",
    microphoneProfile: "sm58",
    calibration: null,
    inputGain: "",
    referenceSpeaker: null,
  };
}

/** What an earlier version of the app saved, brought into today's shape. */
export function restoredContext(saved: MeasurementContext): MeasurementContext {
  const fresh = initialContext(),
    { profile } = saved;
  return {
    ...fresh,
    ...saved,
    // The Apple TV plays 48 kHz; earlier profiles could ask for 96 kHz over USB.
    profile: { ...fresh.profile, ...profile, sampleRate: 48000 },
    inputGain: saved.inputGain === "未確認" ? "" : saved.inputGain,
    run: undefined,
    receiver: undefined,
    input: undefined,
  };
}
