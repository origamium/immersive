import { expect, test } from "@playwright/test";

// The iPhone app bridge is simulated; this test never sends a command to a real AVR.
test("AVR controls respect the measurement lock and retain explicit speaker mapping", async ({
  page,
}) => {
  const receiver = "10000000-0000-4000-8000-000000000003";
  let locked = false;
  const operations: Record<string, unknown>[] = [];
  await page.exposeFunction(
    "__acousticLabBridge",
    (message: {
      op: string;
      body: { method?: string; path?: string; body?: Record<string, unknown> };
    }) => {
      const now = new Date().toISOString();
      if (message.op !== "avr.request") return [];
      const { path, body } = message.body;
      if (path === "/api/receivers")
        return [{ id: receiver, name: "Test AVC", mac_device_id: "local" }];
      if (path === "/api/operation") {
        operations.push(body ?? {});
        return { status: "succeeded" };
      }
      return {
        receiver_id: receiver,
        observed_at: now,
        received_at: now,
        revision: "a".repeat(64),
        preset: null,
        measurement: locked ? { id: "measurement", interrupted: false } : null,
        state: {
          schemaVersion: 1,
          observedAt: now,
          zones: {
            zone1: {
              power: "ON",
              volume: 40,
              limit: 98,
              muted: false,
              source: "CD",
            },
          },
          channels: [
            { name: "FL", active: true, value: 24 },
            { name: "FHL", active: true, value: 24 },
          ],
          sources: [{ name: "CD", function: "CD", enabled: true }],
          modes: [{ name: "STEREO", selected: true }],
          surround: "STEREO",
          inputSignal: [],
          activeSpeakers: [],
          details: {},
          errors: {},
        },
      };
    }
  );
  await page.addInitScript(() => {
    const bridge = (
      window as unknown as {
        __acousticLabBridge: (m: unknown) => Promise<unknown>;
      }
    ).__acousticLabBridge;
    (window as unknown as { webkit: unknown }).webkit = {
      messageHandlers: {
        acousticLab: { postMessage: (m: unknown) => bridge(m) },
      },
    };
  });
  await page.goto("/");
  await page.getByRole("button", { name: /AVR/ }).click();
  await expect(page.locator(".avr-connection")).toContainText("接続中");
  await page.getByLabel("このAVRの条件を測定前後に取得する").check();
  const mapping = page
    .getByRole("heading", { name: "測定条件との対応" })
    .locator("..");
  await mapping
    .getByRole("combobox", { name: "TFL", exact: true })
    .selectOption("FHL");
  await expect(
    mapping.getByRole("combobox", { name: "TFL", exact: true })
  ).toHaveValue("FHL");
  await page.getByRole("button", { name: "音量を適用", exact: true }).click();
  await expect.poll(() => operations.length).toBe(1);
  expect(operations[0].expectedRevision).toBe("a".repeat(64));
  expect(operations[0].kind).toBe("volume");
  await expect(page.getByText("succeeded", { exact: true })).toBeVisible();
  locked = true;
  await expect(page.getByText(/測定ロック中/)).toBeVisible();
  await expect(
    page.getByRole("button", { name: "音量を適用", exact: true })
  ).toBeDisabled();
  await expect(
    page.getByRole("button", { name: "ミュートON", exact: true })
  ).toBeEnabled();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth
    )
  ).toBe(true);
});
