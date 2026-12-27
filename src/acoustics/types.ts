import type {
  ClarityMetric,
  DistortionPoint,
  EarlyResponse,
  GroupDelayPoint,
  Spectrogram,
} from "./metrics";
import type { ReceiverRecord } from "./receiver";

export type Point3 = [number, number, number];
export type QualityLevel = "verified" | "relative" | "invalid";
/** What the Apple TV plays: two channels, lossless 7.1, or Apple's spatial format that reaches the receiver as Dolby Atmos. */
export type StimulusFormat = "stereo" | "multiCh" | "dolbyAtmos";
export interface SpeakerPosition {
  id: string;
  label: string;
  position: Point3;
}
export interface PlaybackProfile {
  sampleRate: number;
  amplitudeDBFS: number;
  sweepSeconds: number;
  startHz: number;
  endHz: number;
  repeats: number;
  target: ResponsePoint[];
}
export interface RoomModel {
  name: string;
  width: number;
  depth: number;
  height: number;
  temperature: number;
  listener: Point3;
  speakers: SpeakerPosition[];
}
export interface ResponsePoint {
  hz: number;
  db: number;
  phase?: number;
}
export interface Calibration {
  name: string;
  sha256: string;
  orientation: "0" | "90" | "other";
  points: ResponsePoint[];
}
export interface MeasurementContext {
  room: RoomModel;
  profile: PlaybackProfile;
  speakerId: string;
  format?: StimulusFormat;
  position: Point3;
  positionName?: string;
  orientation: string;
  microphone: string;
  microphoneProfile?: "sm58" | "measurement" | "unknown";
  input?: {
    deviceId: string;
    label: string;
    /** Physical input channel, numbered from 1. */
    channel: number;
    channelCount: number;
    sampleRate: number;
    /** Where iOS can set it, 0…1. */
    gain?: number;
  };
  calibration: Calibration | null;
  /** A note: the knob of an audio interface cannot be read. */
  inputGain: string;
  /** The loudspeaker that plays the timing markers. */
  referenceSpeaker: string | null;
  /** Measurements that were started together. */
  run?: { id: string; pass: number };
  /** Name of the device that played the signal. */
  player?: string;
  receiver?: ReceiverRecord;
}
export interface DecayMetric {
  hz: number;
  edt: number | null;
  t20: number | null;
  t30: number | null;
  rSquared: number | null;
  reason?: string;
}
export interface AnalysisDetails {
  impulse?: { seconds: number; value: number }[];
  waterfall?: { seconds: number; response: ResponsePoint[] }[];
  early?: EarlyResponse;
  groupDelay?: GroupDelayPoint[];
  spectrogram?: Spectrogram;
  distortion?: DistortionPoint[];
  /** What the background noise before the sweep amounts to on the scale of `response`. */
  noiseFloor?: ResponsePoint[];
}
export interface AnalysisResult extends AnalysisDetails {
  schemaVersion: 1;
  id: string;
  sessionId: string;
  createdAt: string;
  version: string;
  source:
    | "frequency-import"
    | "impulse-import"
    | "sweep"
    | "noise-average"
    | "example";
  title: string;
  context: MeasurementContext;
  response: ResponsePoint[];
  quality: {
    level: QualityLevel;
    reasons: string[];
    snrDB: number | null;
    clippedSamples: number;
    driftPPM: number | null;
  };
  decay?: DecayMetric[];
  clarity?: ClarityMetric[];
  /** Speech transmission index without background noise. */
  sti?: number | null;
  /** Direction of the first movement below 1 kHz. */
  polarity?: 1 | -1 | null;
  /** Arrival of the direct sound after the timing marker of the reference loudspeaker. */
  delaySeconds: number | null;
  rawArtifactId: string | null;
  localCaptureId?: string;
}
export interface AmbientObservation {
  schemaVersion: 1;
  id: string;
  createdAt: string;
  context: MeasurementContext;
  localCaptureId: string;
  durationSeconds: number;
  sampleRate: number;
  /** Input power spectral density, not a transfer response or calibrated SPL. */
  spectrumUnit: "dBFS/Hz";
  spectrum: ResponsePoint[];
  rmsDBFS: number;
  peakDBFS: number;
  clippedSamples: number;
  reasons: string[];
  /** Sound pressure levels and noise rating curves, if the input was matched to a level meter. */
  loudness?: { a: number; nc: number; nr: number };
}
export interface Experiment {
  id: string;
  name: string;
  beforeId: string;
  afterId: string;
  hypothesis: string;
  change: string;
  listeningNotes: string;
  createdAt: string;
}
export interface LocalCapture {
  ownerTabId?: string;
  purpose?: "sweep" | "ambient" | "manual";
  id: string;
  createdAt: string;
  context: MeasurementContext;
  sampleRate: number;
  frames: number;
  chunkCount: number;
  /** "uploaded" appears only in captures from earlier versions that synced to a server; the PCM is still local. */
  status: "recording" | "complete" | "interrupted" | "uploaded";
  reason?: string;
}
