import { expect, test } from "@playwright/test";
import standardSweep from "../../src/acoustics/default-stimuli.json" with {
  type: "json",
};

// The iPhone app bridge is simulated; nothing is played.
test("the bundled sweeps cover the front pair and subwoofer and set matching conditions", async ({
  page,
}) => {
  const stimuli: Record<string, unknown>[] = [];
  await page.exposeFunction(
    "__acousticLabBridge",
    ({ op, body }: { op: string; body: Record<string, unknown> }) => {
      if (op !== "stimulus.addBundled")
        return op === "stimulus.list" ? stimuli : [];
      const asset = standardSweep.assets.find(
        (a) => a.filename === body.filename
      );
      stimuli.push({
        id: asset?.sha256,
        filename: body.filename,
        mediaProfile: body.mediaProfile,
        context: body.context,
        channelMappingVerified: false,
      });
      return stimuli.at(-1);
    }
  );
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "userAgent", {
      value: "Mozilla/5.0 AcousticIOS/1",
    });
    const w = window as unknown as {
      __acousticLabBridge: (m: unknown) => Promise<unknown>;
      webkit: unknown;
    };
    const bridge = w.__acousticLabBridge;
    w.webkit = {
      messageHandlers: {
        acousticLab: { postMessage: (m: unknown) => bridge(m) },
      },
    };
  });
  await page.goto("/");
  const material = page.getByLabel("再生する素材");
  const trial = page.getByLabel("素材のチャンネル検証モード");
  await expect(trial).not.toBeChecked();
  await material.selectOption({ label: "標準スイープ · 未検証" });
  await expect(trial).toBeChecked();
  await expect(material).toHaveValue(standardSweep.assets[0].sha256);
  expect(stimuli).toHaveLength(1);
  expect(stimuli[0].context).toMatchObject({
    speakerId: "FL",
    referenceSpeaker: null,
    profile: {
      route: "apple-tv",
      sampleRate: standardSweep.sampleRate,
      sweepSeconds: standardSweep.sweepSeconds,
      startHz: 20,
      endHz: 20000,
      amplitudeDBFS: standardSweep.amplitudeDBFS,
    },
  });
  // FL's file must not stay selected for another speaker, and height speakers have no bundled file.
  await page.getByRole("button", { name: /^FR/ }).click();
  await expect(material).toHaveValue("");
  await expect(material.locator("option")).toHaveCount(2);
  // The subwoofer's sweep is band-limited and takes its time markers from FL.
  await page.getByRole("button", { name: /^LFE/ }).click();
  await material.selectOption({ label: "標準スイープ · 未検証" });
  await expect(material).toHaveValue(standardSweep.assets[2].sha256);
  expect(stimuli[1]).toMatchObject({
    mediaProfile: "multiCh",
    context: {
      speakerId: "LFE",
      referenceSpeaker: "FL",
      profile: { startHz: 15, endHz: 400 },
    },
  });
  await page.getByRole("button", { name: /^TFL/ }).click();
  await expect(material.locator("option")).toHaveCount(1);
});
