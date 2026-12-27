import { expect, type Page, test } from "@playwright/test";

const tab = (page: Page, name: string) =>
  page
    .getByRole("navigation", { name: "画面" })
    .getByRole("button", { name, exact: true })
    .click();
const importResponse = async (page: Page, name: string, text: string) => {
  await tab(page, "測定");
  await page.getByLabel("周波数応答（TXT・FRD・CSV）").setInputFiles({
    name,
    mimeType: "text/plain",
    buffer: Buffer.from(text),
  });
};

test("imports responses, compares them and keeps the settings after a reload", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto("/");
  await expect(page.getByText("測定はiPhoneアプリで行います")).toBeVisible();
  await importResponse(
    page,
    "before.frd",
    "20 70\n40 73\n80 76\n160 72\n320 70\n1000 70\n10000 69\n20000 68"
  );
  await expect(page.getByRole("img", { name: "周波数応答" })).toBeVisible();
  await page.getByRole("button", { name: "情報", exact: true }).click();
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "周波数応答（CSV）" }).click();
  expect((await download).suggestedFilename()).toMatch(/^before-frd.*\.csv$/);
  await importResponse(
    page,
    "after.frd",
    "20 70\n40 71\n80 72\n160 71\n320 70\n1000 70\n10000 69\n20000 68"
  );

  await tab(page, "履歴");
  await page.getByLabel("変更前").selectOption({ label: "before.frd" });
  await expect(page.getByLabel("変更後")).toContainText("after.frd");
  await expect(page.getByText("形の差（RMS）")).toBeVisible();
  await page.getByText("記録に残す").click();
  await page.getByLabel("変えたこと").fill("スピーカーを20 cm移動");
  await page.getByLabel("ねらい").fill("壁面反射");
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await expect(
    page.getByText("after.frd · スピーカーを20 cm移動")
  ).toBeVisible();

  await tab(page, "設定");
  await page.getByLabel("幅", { exact: true }).fill("4.5");
  await page.reload();
  await tab(page, "設定");
  await expect(page.getByLabel("幅", { exact: true })).toHaveValue("4.5");

  await tab(page, "履歴");
  await page.getByRole("button", { name: "編集" }).click();
  await page
    .getByRole("button", { name: /を削除$/ })
    .first()
    .click();
  await page.getByRole("button", { name: "削除", exact: true }).last().click();
  await expect(page.getByRole("button", { name: /after\.frd$/ })).toHaveCount(
    0
  );
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth
    )
  ).toBe(true);
  expect(errors).toEqual([]);
});

test("rejects malformed responses and never fabricates measurements", async ({
  page,
}) => {
  await page.goto("/");
  await importResponse(page, "bad.frd", "20 0\n20 0\n40 0");
  await expect(page.getByRole("alertdialog")).toContainText("重複");
  await page.getByRole("button", { name: "OK" }).click();
  for (const name of ["解析", "履歴"]) {
    await tab(page, name);
    await expect(
      page.getByRole("heading", { name: "測定がありません" })
    ).toBeVisible();
  }
});

test("draws the loudspeaker layouts without asking the internet for anything", async ({
  page,
}) => {
  const outside: string[] = [];
  await page.route(/^https?:\/\/(?!127\.0\.0\.1)/, (route) => {
    outside.push(route.request().url());
    return route.abort();
  });
  await page.goto("/");
  await tab(page, "設定");
  await page.getByText("スピーカー配置のビジュアライザー").click();
  await page.getByLabel("構成").selectOption({ label: "11.1ch (7.1.4) Top" });
  const layout = page.getByRole("img", { name: "11.1ch (7.1.4) Topの3D表示" });
  for (const name of ["FL", "SBR", "TRL"])
    await expect(layout.getByText(name, { exact: true })).toBeVisible();
  expect(outside).toEqual([]);
});
