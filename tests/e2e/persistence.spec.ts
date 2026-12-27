import { readFile } from "node:fs/promises";
import { expect, type Page, test } from "@playwright/test";

const tab = (page: Page, name: string) =>
  page
    .getByRole("navigation", { name: "画面" })
    .getByRole("button", { name, exact: true })
    .click();

test("a new iPhone gets the measurements and the room from a backup", async ({
  page,
  browser,
}) => {
  await page.goto("/");
  await page.getByLabel("周波数応答（TXT・FRD・CSV）").setInputFiles({
    name: "old.frd",
    mimeType: "text/plain",
    buffer: Buffer.from("20 70\n1000 70\n20000 68"),
  });
  await tab(page, "設定");
  await page.getByLabel("幅", { exact: true }).fill("4.5");
  await tab(page, "履歴");
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "測定結果を書き出す" }).click();
  const backup = await (await download).path();

  const other = await (await browser.newContext()).newPage();
  for (const width of ["4.5", "3.5"]) {
    await other.goto(page.url());
    await tab(other, "履歴");
    await other.getByLabel("バックアップから読み込む").setInputFiles({
      name: "backup.zip",
      mimeType: "application/zip",
      buffer: await readFile(backup),
    });
    await expect(other.getByRole("button", { name: /old\.frd$/ })).toHaveCount(
      1
    );
    await tab(other, "設定");
    await expect(other.getByLabel("幅", { exact: true })).toHaveValue(width);
    // What has been entered here stays the second time.
    await other.getByLabel("幅", { exact: true }).fill("3.5");
  }
});

test("upgrades an existing v1 cache without losing recordings or settings", async ({
  page,
}) => {
  await page.addInitScript(() => {
    const request = indexedDB.open("immersive-acoustics-v1", 1);
    request.onupgradeneeded = () => {
      for (const name of [
        "results",
        "captures",
        "chunks",
        "experiments",
        "settings",
      ])
        request.result.createObjectStore(name);
      const transaction = request.transaction;
      if (!transaction) throw new Error("Missing database upgrade transaction");
      transaction.objectStore("settings").put("preserved", "legacy-marker");
      transaction
        .objectStore("chunks")
        .put(new Float32Array([0.125]).buffer, "legacy-pcm");
    };
    request.onsuccess = () => request.result.close();
  });
  await page.goto("/");
  await expect(page.getByRole("button", { name: /^FL / })).toBeVisible();
  const stored = await page.evaluate(
    () =>
      new Promise<{
        version: number;
        stores: string[];
        marker: unknown;
        pcm: number;
      }>((resolve, reject) => {
        const request = indexedDB.open("immersive-acoustics-v1");
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const db = request.result;
          const tx = db.transaction(["settings", "chunks"]);
          const marker = tx.objectStore("settings").get("legacy-marker");
          const pcm = tx.objectStore("chunks").get("legacy-pcm");
          tx.oncomplete = () => {
            resolve({
              version: db.version,
              stores: [...db.objectStoreNames],
              marker: marker.result,
              pcm: new Float32Array(pcm.result)[0],
            });
            db.close();
          };
          tx.onerror = () => reject(tx.error);
        };
      })
  );
  expect(stored).toEqual({
    version: 3,
    stores: expect.arrayContaining(["observations", "details"]),
    marker: "preserved",
    pcm: 0.125,
  });
});
