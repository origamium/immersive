import { native } from "../acoustics/native";

export interface ReceiverZone {
  power?: string;
  volume?: number;
  limit?: number;
  muted?: boolean;
  source?: string;
  name?: string;
}
export interface ReceiverState {
  simulated?: boolean;
  unknownConditions?: string[];
  schemaVersion: 1;
  observedAt: string;
  zones: Record<string, ReceiverZone>;
  channels: {
    name: string;
    active: boolean;
    value?: number;
    speakerType?: number;
  }[];
  sources: {
    name: string;
    function: string;
    enabled: boolean;
    displayName?: string;
  }[];
  modes: { name: string; selected: boolean }[];
  surround?: string;
  friendlyName?: string;
  inputSignal: { name: string; control?: number }[];
  activeSpeakers: { name: string; control?: number }[];
  details: Record<string, Record<string, { value: string; control?: number }>>;
  errors: Record<string, string>;
}
export interface ReceiverLease {
  id: string;
  before: ReceiverState;
  after?: ReceiverState;
  expiresAt: string;
  interrupted: boolean;
  reason?: string;
}
export interface ReceiverPreset {
  id: string;
  createdAt: string;
  before: Record<string, number>;
  applied: Record<string, number>;
  outcome: string;
}
export interface ReceiverObservation {
  receiver_id: string;
  observed_at: string;
  received_at: string;
  revision: string;
  state: ReceiverState;
  measurement: ReceiverLease | null;
  preset: ReceiverPreset | null;
}
export interface Receiver {
  id: string;
  name: string;
  mac_device_id: string;
}
export interface AvrOutcome {
  status: string;
  error?: string;
  state?: ReceiverState;
  measurement?: ReceiverLease;
  observation?: { method: string; raw: string };
  snapshotId?: string;
  changes?: { command: string; status: string; error?: string }[];
}
export interface AvrControlClient {
  receivers(): Promise<Receiver[]>;
  observation(id: string): Promise<ReceiverObservation | null>;
  execute(
    id: string,
    revision: string,
    kind: string,
    body?: Record<string, unknown>,
    signal?: AbortSignal
  ): Promise<AvrOutcome>;
}
export const avrFresh = (
  observation: ReceiverObservation | null,
  now = Date.now()
) =>
  !!observation &&
  now - Date.parse(observation.received_at) < 20_000 &&
  now - Date.parse(observation.observed_at) < 30_000;
/** The receiver service API shared by the Mac loopback server and the iPhone app (same paths and bodies). */
abstract class ServiceAvrClient implements AvrControlClient {
  protected abstract request<T>(path: string, body?: unknown): Promise<T>;
  receivers() {
    return this.request<Receiver[]>("/api/receivers");
  }
  observation(id: string) {
    return this.request<ReceiverObservation>(
      `/api/receivers/${encodeURIComponent(id)}`
    );
  }
  async execute(
    id: string,
    revision: string,
    kind: string,
    body: Record<string, unknown> = {},
    signal?: AbortSignal
  ) {
    if (signal?.aborted) throw new Error("操作を中断しました");
    // One clock reading: the receiver rejects windows longer than 10 s.
    const now = Date.now();
    const outcome = await this.request<AvrOutcome>("/api/operation", {
      id: crypto.randomUUID(),
      receiverId: id,
      expectedRevision: revision,
      kind,
      ...body,
      createdAt: new Date(now).toISOString(),
      expiresAt: new Date(now + 10_000).toISOString(),
    });
    if (outcome.status === "rejected")
      throw new Error(outcome.error ?? "操作が拒否されました");
    return outcome;
  }
}
/** Receiver connected to the iPhone app; available only inside it. */
export class NativeAvrClient extends ServiceAvrClient {
  protected request<T>(path: string, body?: unknown) {
    return native<T>("avr.request", {
      method: body === undefined ? "GET" : "POST",
      path,
      body,
    });
  }
}
/** Mac Companion loopback, for a browser on that Mac. */
export class LocalAvrClient extends ServiceAvrClient {
  private base: string;
  private token: string;
  constructor(base: string, token: string) {
    super();
    this.base = base;
    this.token = token;
    const url = new URL(base);
    if (
      url.protocol !== "http:" ||
      url.hostname !== "127.0.0.1" ||
      url.username ||
      url.password ||
      url.search ||
      url.hash
    )
      throw new Error("Macの127.0.0.1のみ指定できます");
  }
  protected async request<T>(path: string, body?: unknown): Promise<T> {
    const response = await fetch(`${this.base.replace(/\/$/, "")}${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: {
        Authorization: `Bearer ${this.token}`,
        "Content-Type": "application/json",
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (!response.ok) throw new Error(`Mac API: ${response.status}`);
    return response.json();
  }
}
