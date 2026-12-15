import type { MeasurementContext } from "./types";

/** An Apple TV paired with the iPhone app. */
export interface LinkEndpoint {
  id: string;
  name: string;
  kind: "tv";
  paired: boolean;
  online: boolean;
}

/** Test media kept by the iPhone app. `id` is the file's SHA-256. */
export interface StimulusRecord {
  id: string;
  filename: string;
  bytes: number;
  mediaProfile: "stereo" | "multiCh" | "dolbyAtmos";
  createdAt: string;
  context: MeasurementContext;
  channelMappingVerified: boolean;
  validation?: Record<string, unknown> | null;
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

/** True inside the iPhone app, which owns devices, stored media and the AVR connection. */
export const hasNative = () => handler() !== null;

export async function native<T>(
  op: string,
  body: Record<string, unknown> = {}
): Promise<T> {
  const h = handler();
  if (!h) throw new Error("この操作はiPhoneアプリ内でのみ使えます");
  return (await h.postMessage({ op, body })) as T;
}

/** One request to a paired endpoint (prepare / start / renew / stop / hello). */
export const linkRequest = <T = Record<string, unknown>>(
  endpoint: string,
  op: string,
  body: Record<string, unknown> = {}
) => native<T>("link.request", { endpoint, op, body });
