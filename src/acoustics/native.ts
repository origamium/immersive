import type { MeasurementContext, StimulusFormat } from "./types";

/** An Apple TV paired with the iPhone app. */
export interface LinkEndpoint {
  id: string;
  name: string;
  kind: "tv";
  paired: boolean;
  online: boolean;
}

/** A media file the owner brought in. `id` is its SHA-256. */
export interface StimulusRecord {
  id: string;
  filename: string;
  bytes: number;
  mediaProfile: StimulusFormat;
  createdAt: string;
  context: MeasurementContext;
}

interface MessageHandler {
  postMessage(message: unknown): Promise<unknown>;
}

function handler(): MessageHandler | null {
  const webkit = (
    globalThis as {
      webkit?: { messageHandlers?: Record<string, MessageHandler> };
    }
  ).webkit;
  return webkit?.messageHandlers?.acousticLab ?? null;
}

/** True inside the iPhone app, which owns the microphone, the Apple TV link and the receiver. */
export const hasNative = () => handler() !== null;

export async function native<T>(op: string, body: object = {}): Promise<T> {
  const h = handler();
  if (!h) throw new Error("この操作はiPhoneアプリ内でのみ使えます");
  return (await h.postMessage({ op, body })) as T;
}

/** One request to a paired Apple TV (prepare / start / renew / stop / hello). */
export const linkRequest = <T = Record<string, unknown>>(
  endpoint: string,
  op: string,
  body: Record<string, unknown> = {}
) => native<T>("link.request", { endpoint, op, body });

/** Links that the iPhone app follows itself: to one of its other tabs, or to the share sheet for a test signal. */
export const appTab = (tab: "devices" | "receiver") => `lab://tab/${tab}`;
export const shareSignal = (id: string) => {
  window.location.href = `lab://signal/${id}`;
};
