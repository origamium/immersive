import { expect, type Page, test } from "@playwright/test";

/** A mono float WAV: the direct sound plus ringing room modes. */
function impulseResponse(modes: [hz: number, gain: number, t60: number][]) {
  const rate = 48000,
    frames = rate * 2;
  const wav = Buffer.alloc(44 + frames * 4);
  wav.write("RIFF", 0);
  wav.writeUInt32LE(wav.length - 8, 4);
  wav.write("WAVEfmt ", 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(3, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(rate, 24);
  wav.writeUInt32LE(rate * 4, 28);
  wav.writeUInt16LE(4, 32);
  wav.writeUInt16LE(32, 34);
  wav.write("data", 36);
  wav.writeUInt32LE(frames * 4, 40);
  for (let i = 0; i < frames; i++) {
    const t = i / rate;
    let x = i === 0 ? 0.5 : 0;
    for (const [hz, gain, t60] of modes)
      x += gain * 10 ** ((-3 * t) / t60) * Math.sin(2 * Math.PI * hz * t);
    wav.writeFloatLE(x, 44 + i * 4);
  }
  return wav;
}
const tab = (page: Page, name: string) =>
  page
    .getByRole("navigation", { name: "画面" })
    .getByRole("button", { name, exact: true })
    .click();
const importIR = async (page: Page, name: string, buffer: Buffer) => {
  await tab(page, "測定");
  await page
    .getByLabel("インパルス応答（WAV）")
    .setInputFiles({ name, mimeType: "audio/wav", buffer });
  await expect(page.getByLabel("測定", { exact: true })).toContainText(name);
};

test("shows the bass decay in 3D and compares two placements on one scale", async ({
  page,
}, testInfo) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto("/");
  await importIR(
    page,
    "after.wav",
    impulseResponse([
      [28.6, 0.0006, 0.5],
      [43, 0.0005, 0.4],
      [69, 0.0005, 0.35],
      [120, 0.0008, 0.2],
    ])
  );
  await importIR(
    page,
    "before.wav",
    impulseResponse([
      [28.6, 0.002, 1.1],
      [43, 0.004, 0.9],
      [69, 0.002, 0.7],
      [86, 0.001, 0.6],
      [120, 0.0008, 0.4],
    ])
  );
  await page.getByRole("button", { name: "減衰", exact: true }).click();
  const view = page.getByRole("img", { name: /低域の減衰の3D表示/ });
  await expect(view).toHaveAttribute("aria-label", /最大は4[23] Hz/);
  await expect(view.locator("canvas")).toBeVisible();
  // The readout starts at the loudest point and follows the touched one.
  const readout = page.locator("figure", { has: view }).locator("figcaption");
  await expect(readout).toHaveText(/^4[23]\.\d Hz · 0 ms · 0\.0 dB$/);
  await view.scrollIntoViewIfNeeded();
  await page.waitForTimeout(500);
  await view.screenshot({ path: testInfo.outputPath("waterfall.png") });
  const box = await view.boundingBox();
  if (!box) throw new Error("Missing 3D view");
  await page.mouse.click(box.x + box.width * 0.55, box.y + box.height * 0.6);
  await expect(readout).not.toHaveText(/ 0 ms · 0\.0 dB$/);

  await tab(page, "履歴");
  await page
    .getByLabel("変更前", { exact: true })
    .selectOption({ label: "before.wav" });
  await page
    .getByLabel("変更後", { exact: true })
    .selectOption({ label: "after.wav" });
  const both = page.getByRole("img", { name: /^変更[前後]の3D表示/ });
  await expect(both).toHaveCount(2);
  const levels = page
    .locator("figure", { has: both })
    .locator("figcaption strong");
  await expect(levels.nth(0)).toHaveText(/ 0\.0 dB$/);
  await expect(levels.nth(1)).toHaveText(/ −\d+\.\d dB$/);
  await both.first().scrollIntoViewIfNeeded();
  await page.waitForTimeout(500);
  await page.screenshot({ path: testInfo.outputPath("compare.png") });
  expect(errors).toEqual([]);
});
