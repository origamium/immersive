import { afterEach, describe, expect, it, vi } from "vitest";
import { NativeAvrClient } from "./client";

describe("AVR through the iPhone app", () => {
  afterEach(() => {
    delete (globalThis as { webkit?: unknown }).webkit;
  });

  function install(reply: (message: unknown) => unknown) {
    const postMessage = vi.fn(async (message: unknown) => reply(message));
    (globalThis as { webkit?: unknown }).webkit = {
      messageHandlers: { acousticLab: { postMessage } },
    };
    return postMessage;
  }

  it("uses the receiver service paths of the Mac loopback API", async () => {
    const post = install(() => [
      { id: "r", name: "AVR", mac_device_id: "local" },
    ]);
    await new NativeAvrClient().receivers();
    expect(post).toHaveBeenCalledWith({
      op: "avr.request",
      body: { method: "GET", path: "/api/receivers", body: undefined },
    });
  });

  it("sends revision-checked operations and surfaces rejections", async () => {
    const post = install(() => ({
      status: "rejected",
      error: "stale revision",
    }));
    await expect(
      new NativeAvrClient().execute("r", "rev", "volume", { value: -40 })
    ).rejects.toThrow("stale revision");
    const { body } = post.mock.calls[0][0] as {
      body: { method: string; path: string; body: Record<string, unknown> };
    };
    expect(body.method).toBe("POST");
    expect(body.path).toBe("/api/operation");
    expect(body.body).toMatchObject({
      receiverId: "r",
      expectedRevision: "rev",
      kind: "volume",
      value: -40,
    });
    expect(
      Date.parse(String(body.body.expiresAt)) -
        Date.parse(String(body.body.createdAt))
    ).toBeLessThanOrEqual(10_000);
  });

  it("is unavailable outside the app", async () => {
    await expect(new NativeAvrClient().receivers()).rejects.toThrow(
      "iPhoneアプリ内"
    );
  });
});
