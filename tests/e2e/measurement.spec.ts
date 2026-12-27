import { readFile } from "node:fs/promises";
import { expect, type Page, test } from "@playwright/test";
import { phone } from "./phone";

const tab = (page: Page, name: string) =>
  page
    .getByRole("navigation", { name: "画面" })
    .getByRole("button", { name, exact: true })
    .click();
const speaker = (page: Page, name: string) =>
  page
    .getByRole("group", { name: "スピーカー", exact: true })
    .getByRole("button", { name: new RegExp(`^${name} `) });
/** Every request to the phone since the page was opened. */
const requests = (page: Page) =>
  page.evaluate(
    () =>
      (
        window as unknown as {
          phoneLog: { op: string; body: Record<string, unknown> }[];
        }
      ).phoneLog
  );

/** Measures some loudspeakers of the simulated room with short sweeps. */
async function measure(page: Page, speakers: string[]) {
  await page.getByText("測定の詳細").click();
  await page.getByLabel("スイープの長さ").selectOption("5");
  for (const name of speakers)
    if ((await speaker(page, name).getAttribute("aria-pressed")) !== "true")
      await speaker(page, name).click();
  await page
    .getByRole("button", { name: /^(\d+本を測定|測定を開始)$/ })
    .click();
  await expect(page.getByText("測り終えたスピーカー")).toBeVisible({
    timeout: 60000,
  });
}

let errors: string[];
test.beforeEach(({ page }) => {
  errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
});
test.afterEach(async ({ page }) => {
  expect(errors).toEqual([]);
  // Nothing sticks out sideways.
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth
    )
  ).toBe(true);
});

test("measures a bed, a height and the subwoofer in one run and aligns them", async ({
  page,
}) => {
  test.setTimeout(90000);
  await phone(page);
  await page.goto("/");
  await expect(speaker(page, "TML")).toBeDisabled();
  await measure(page, ["FL", "SL", "SW", "TFL"]);

  const made = (await requests(page)).filter((r) => r.op === "stimulus.make");
  expect(made.map(({ body }) => [body.speaker, body.format])).toEqual([
    ["FL", "multiCh"],
    ["LFE", "multiCh"],
    ["SL", "multiCh"],
    ["TFL", "dolbyAtmos"],
  ]);

  // The simulated receiver has SL at 1.90 m and TFL at 2.40 m; they hang 1.87 m and 2.39 m away.
  await tab(page, "調整");
  const row = (name: string) =>
    page.getByRole("row", { name: new RegExp(`^${name}`) });
  await expect(row("SL")).toContainText(/1\.90→ 1\.8[78]/);
  await expect(row("TFL")).toContainText("2.40");
  await expect(row("TFL")).not.toContainText("→");
  await expect(row("SW")).toContainText("—");
  await page.getByRole("button", { name: "AVアンプに書き込む" }).click();
  await page.getByRole("button", { name: "書き込む", exact: true }).click();
  await expect(page.getByText(/^書き込みました/)).toBeVisible();
  const applied = (await requests(page)).find((r) => r.op === "avr.apply");
  expect(Object.keys(applied?.body.distances ?? {})).toEqual(["SL"]);
  expect(applied?.body.levels).toEqual({});

  // The reflections are those of the room the simulation is built on.
  await tab(page, "解析");
  await page.getByLabel("測定", { exact: true }).selectOption({ label: "SL" });
  await page.getByRole("button", { name: "時間", exact: true }).click();
  await expect(row("1.1 ms")).toContainText("左の壁");
  await expect(row("3.9 ms")).toContainText("天井");
  await page.getByRole("button", { name: "減衰", exact: true }).click();
  await expect(row("1 kHz")).toContainText(/0\.3\d/);
  await page.getByRole("button", { name: "情報", exact: true }).click();
  await expect(page.getByText("PCM · 48 kHz · Direct")).toBeVisible();

  const saved = page.waitForEvent("download");
  await page.getByRole("button", { name: "録音（WAV）", exact: true }).click();
  const path = await (await saved).path();
  const bytes = await readFile(path);
  expect(bytes.toString("ascii", 0, 4)).toBe("RIFF");
  expect(bytes.readUInt32LE(40)).toBe(bytes.length - 44);
  expect(bytes.length).toBeGreaterThan(48000 * 14 * 4);
});

test("repeats a measurement of the subwoofer without spoiling the settings for the others", async ({
  page,
}) => {
  await phone(page, { speed: 8, receiver: false });
  await page.goto("/");
  await page.getByLabel("マイク", { exact: true }).selectOption("iphone");
  await speaker(page, "FL").click();
  await measure(page, ["TFR"]);
  await page.getByRole("button", { name: /^TFR SN比/ }).click();
  await page.getByRole("button", { name: "情報", exact: true }).click();
  // What was noted during the measurement survives another analysis.
  const note = page.getByText(/^Dolby Atmosで届いたかどうかは/);
  await expect(note).toBeVisible();
  const analysed = () =>
    page.evaluate(() => performance.getEntriesByType("resource").length);
  const before = await analysed();
  await page.getByRole("button", { name: "録音から解析し直す" }).click();
  await expect.poll(analysed).toBeGreaterThan(before);
  await expect(
    page.getByRole("button", { name: "録音から解析し直す" })
  ).toBeEnabled();
  await expect(note).toBeVisible();

  await tab(page, "測定");
  await speaker(page, "TFR").click();
  await measure(page, ["SW"]);
  await page.getByRole("button", { name: /^SW SN比/ }).click();
  await page.getByRole("button", { name: "情報", exact: true }).click();
  await page.getByRole("button", { name: "同じ条件で測り直す" }).click();
  await expect(speaker(page, "SW")).toHaveAttribute("aria-pressed", "true");
  await speaker(page, "SW").click();
  await measure(page, ["FL"]);
  const made = (await requests(page)).filter((r) => r.op === "stimulus.make");
  expect(made.at(-1)?.body).toMatchObject({
    speaker: "FL",
    sweep: { startHz: 20, endHz: 20000, sweepSeconds: 5 },
  });
  // The iPhone's own microphone has not taken the place of the one behind the interface.
  await tab(page, "設定");
  await expect(page.getByLabel("種類")).toHaveValue("sm58");
});

test("finds the subwoofer distance and can put the old one back", async ({
  page,
}) => {
  test.setTimeout(60000);
  await phone(page, { speed: 8 });
  await page.goto("/");
  await tab(page, "調整");
  await page.getByRole("button", { name: "探す", exact: true }).click();
  // 2.66 m away and 4 ms late: as if it were 4.03 m away.
  const back = page.getByRole("button", { name: "元の3.20 mに戻す" });
  await expect(back).toBeVisible({ timeout: 45000 });
  await expect(
    page.getByText(/^3\.20 m → (3\.9|4\.0|4\.1)\d? m$/)
  ).toBeVisible();
  await back.click();
  await expect(back).toBeHidden();
  const applied = (await requests(page)).filter((r) => r.op === "avr.apply");
  expect(applied.at(-1)?.body).toEqual({ distances: { SW: 3.2 } });
});

test("plays noise from one loudspeaker after the other and stops", async ({
  page,
}) => {
  await phone(page);
  await page.goto("/");
  await page.getByRole("button", { name: "ノイズ", exact: true }).click();
  await speaker(page, "TFR").click();
  await expect(page.getByText(/^Dolby Atmos · 48 kHz/)).toBeVisible();
  await speaker(page, "C").click();
  await expect(speaker(page, "C")).toHaveAttribute("aria-current", "true");
  await expect(page.getByText(/^PCM · 48 kHz/)).toBeVisible();
  await page.getByRole("button", { name: "停止", exact: true }).click();
  await expect(speaker(page, "C")).not.toHaveAttribute("aria-current");
  // Nobody could stop it from another screen, not even the one that was about to start.
  await speaker(page, "FL").click();
  await expect(page.getByText(/^PCM · 48 kHz/)).toBeVisible();
  await page.evaluate(() => {
    for (const name of ["FR ", "設定"])
      [...document.querySelectorAll("button")]
        .find((b) => (b.ariaLabel ?? b.textContent)?.startsWith(name))
        ?.click();
  });
  await expect(page.getByLabel("室温")).toBeVisible();
  await tab(page, "測定");
  // This can be pressed only while nothing sounds.
  await expect(
    page.getByRole("button", { name: "スイープ", exact: true })
  ).toBeEnabled();
  const played = (await requests(page))
    .filter((r) => r.op === "link.request" && r.body.op !== "renew")
    .map((r) => r.body.op)
    .join(" ");
  expect(played).toBe(Array(3).fill("prepare start stop").join(" "));
});

test("reads levels, matches them to a level meter and keeps the spectrum", async ({
  page,
}) => {
  await phone(page);
  await page.goto("/");
  await tab(page, "ライブ");
  await page.getByLabel("ピンクノイズ").selectOption({ index: 1 });
  await page.getByRole("button", { name: "鳴らして測る" }).click();
  const readout = page.getByRole("region", { name: "音の大きさ" });
  await expect(readout).toContainText(/−\d+\.\d\s*dBFS\(A\)/);
  await page.waitForTimeout(3000);
  await page.getByLabel("騒音計の値").fill("45");
  await page.getByRole("button", { name: "この値に合わせる" }).click();
  await expect(readout).toContainText(/4[45]\.\d\s*dB\(A\)/);
  await expect(page.getByText(/^NC-\d+ · NR \d+$/)).toBeVisible();
  await page.getByRole("button", { name: "このスペクトルを保存" }).click();
  await page.getByRole("button", { name: "保存したスペクトルを見る" }).click();
  await expect(page.getByLabel("測定", { exact: true })).toContainText(
    "FLのピンクノイズ"
  );
  await tab(page, "履歴");
  await expect(page.getByText("FLのピンクノイズ")).toBeVisible();
  // The match belongs to this input and is still there later.
  await page.reload();
  await tab(page, "ライブ");
  await expect(readout).toContainText("dB(A)");
  await expect(readout).not.toContainText("dBFS");
});

test("says what is missing instead of measuring without it", async ({
  page,
}) => {
  await phone(page, { appleTV: false, receiver: false });
  await page.goto("/");
  await expect(
    page.getByRole("link", { name: "Apple TVをペアリング" })
  ).toHaveAttribute("href", "lab://tab/devices");
  await expect(
    page.getByRole("link", { name: "AVアンプに接続" })
  ).toBeVisible();
  // Another device can play the signal by hand.
  await page.getByRole("button", { name: "測定を開始" }).click();
  await expect(
    page.getByText("ほかの機器で信号を再生してください")
  ).toBeVisible();
  await page.getByRole("button", { name: "停止", exact: true }).click();
  await expect(page.getByRole("button", { name: "測定を開始" })).toBeEnabled();
  await tab(page, "調整");
  await expect(
    page.getByRole("button", { name: "探す", exact: true })
  ).toBeDisabled();
});
