import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { encodeWav } from "./capture";
import {
  getLocal,
  localCaptures,
  localExperiments,
  localObservations,
  localResults,
  putLocal,
  saveResult,
  sha256,
} from "./local";
import { microphoneQuality } from "./microphones";
import type {
  AmbientObservation,
  AnalysisDetails,
  AnalysisResult,
  Experiment,
  LocalCapture,
  MeasurementContext,
} from "./types";

export function download(
  name: string,
  data: Blob | string,
  type = "text/plain"
) {
  const url = URL.createObjectURL(
    typeof data === "string" ? new Blob([data], { type }) : data
  );
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}
const escapeHTML = (s: string) =>
  s.replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ] ?? c
  );
export function resultCSV(result: AnalysisResult) {
  result = microphoneQuality(result);
  return `# Acoustic Lab ${result.version}\n# id ${result.id}\n# quality ${result.quality.level}\nfrequency_hz,level_db,phase_degrees\n${result.response.map((p) => `${p.hz},${p.db},${p.phase ?? ""}`).join("\n")}\n`;
}
/** The text format that Room EQ Wizard and most other programs import. */
export function resultText(result: AnalysisResult) {
  return `* ${result.title}\n* ${result.createdAt}\n* Freq(Hz) SPL(dB) Phase(degrees)\n${result.response.map((p) => `${p.hz.toFixed(3)} ${p.db.toFixed(3)} ${(p.phase ?? 0).toFixed(3)}`).join("\n")}\n`;
}
/** An impulse response at full scale. Programs look for its peak, so the exact level does not matter to them. */
export function impulseWav(
  samples: Float32Array<ArrayBuffer>,
  sampleRate: number
) {
  let peak = 0;
  for (const x of samples) peak = Math.max(peak, Math.abs(x));
  return encodeWav(
    sampleRate,
    [samples.map((x) => x / (peak || 1)).buffer],
    samples.length
  );
}
export function observationCSV(observation: AmbientObservation) {
  return `# Acoustic Lab ambient spectrum\n# id ${observation.id}\n# duration_seconds ${observation.durationSeconds}\n# rms_dbfs ${observation.rmsDBFS}\n# peak_dbfs ${observation.peakDBFS}\n# spectrum_unit dBFS/Hz\n# Uncalibrated input levels; not SPL or transfer response\nfrequency_hz,power_spectral_density_dbfs_per_hz\n${observation.spectrum.map((p) => `${p.hz},${p.db}`).join("\n")}\n`;
}
export function reportHTML(result: AnalysisResult) {
  result = microphoneQuality(result);
  const finite = result.response.filter(
    (p) => p.hz >= 20 && p.hz <= 20000 && Number.isFinite(p.db)
  );
  const low = Math.min(...finite.map((p) => p.db), 0) - 5,
    high = Math.max(...finite.map((p) => p.db), 0) + 5;
  const path = finite
    .map(
      (p, i) =>
        `${i ? "L" : "M"}${40 + (Math.log10(p.hz / 20) / 3) * 720},${230 - ((p.db - low) / (high - low)) * 200}`
    )
    .join(" ");
  return `<!doctype html><html lang="ja"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${escapeHTML(result.title)}</title><style>body{font:16px system-ui;max-width:900px;margin:40px auto;padding:20px;color:#123}svg{width:100%;background:#f0f5f5}pre{white-space:pre-wrap;overflow-wrap:anywhere}td,th{padding:8px;border-bottom:1px solid #ddd;text-align:left}@media print{body{margin:0}}</style><h1>${escapeHTML(result.title)}</h1><p>${escapeHTML(result.createdAt)} · ${escapeHTML(result.version)} · ${escapeHTML(result.quality.level)}</p><p>${escapeHTML(result.quality.reasons.join(" / "))}</p><svg viewBox="0 0 800 270" role="img" aria-label="周波数応答"><path d="${path}" fill="none" stroke="#007965" stroke-width="2"/><text x="40" y="258">20 Hz</text><text x="700" y="258">20 kHz</text><text x="5" y="20">dB</text></svg><p>レベルは校正条件に依存します。感度校正なしの値は絶対SPLではありません。</p><h2>品質</h2><p>SNR: ${result.quality.snrDB ?? "未評価"} dB / drift: ${result.quality.driftPPM ?? "未評価"} ppm / clipping: ${result.quality.clippedSamples}</p><h2>帯域減衰 [s]</h2><table><tr><th>Hz</th><th>EDT</th><th>T20</th><th>T30</th><th>判定</th></tr>${(result.decay ?? []).map((d) => `<tr><td>${d.hz}</td><td>${d.edt?.toFixed(3) ?? "—"}</td><td>${d.t20?.toFixed(3) ?? "—"}</td><td>${d.t30?.toFixed(3) ?? "—"}</td><td>${escapeHTML(d.reason ?? "")}</td></tr>`).join("")}</table><h2>測定条件・再現情報</h2><pre>${escapeHTML(JSON.stringify(result.context, null, 2))}</pre><p>measurement ${escapeHTML(result.id)} / raw artifact ${escapeHTML(result.rawArtifactId ?? "未登録")}</p></html>`;
}
/** All of a backup has to fit into the memory of the page. */
const BACKUP_LIMIT = 512 * 1024 * 1024;
/** Every measurement as one ZIP file, with the recordings if wanted. */
export async function exportBackup(withRecordings: boolean) {
  const [results, allCaptures, experiments, observations] = await Promise.all([
    localResults(),
    localCaptures(),
    localExperiments(),
    localObservations(),
  ]);
  const captures = withRecordings ? allCaptures : [];
  const context = await getLocal("settings", "context");
  const files: Record<string, Uint8Array> = {};
  let total = 0;
  const add = (path: string, bytes: Uint8Array) => {
    total += bytes.length;
    // The names, the hashes and the index of the file need some room too.
    if (total > BACKUP_LIMIT - 8 * 1024 * 1024)
      throw new Error(
        "録音が多く、1つのファイル（512 MiBまで）に入りません。「測定結果を書き出す」を使うか、いらない測定を削除してください"
      );
    files[path] = bytes;
  };
  add(
    "data.json",
    strToU8(
      JSON.stringify({
        version: 3,
        results,
        captures,
        experiments,
        observations,
        context,
      })
    )
  );
  for (const r of results) {
    const details = await getLocal<AnalysisDetails>("details", r.id);
    if (details) add(`details/${r.id}.json`, strToU8(JSON.stringify(details)));
  }
  for (const c of captures)
    for (let i = 0; i < c.chunkCount; i++) {
      const chunk = await getLocal<ArrayBuffer>("chunks", `${c.id}:${i}`);
      if (!chunk) throw new Error("保存されている録音の一部がありません");
      add(`pcm/${c.id}/${i}.f32`, new Uint8Array(chunk));
    }
  const hashes: Record<string, string> = {};
  for (const [path, bytes] of Object.entries(files))
    hashes[path] = await sha256(bytes.slice().buffer);
  files["manifest.json"] = strToU8(
    JSON.stringify({
      version: 1,
      scope: "this-browser-cache",
      createdAt: new Date().toISOString(),
      hashes,
    })
  );
  download(
    `acoustic-backup-${new Date().toISOString().slice(0, 10)}.zip`,
    new Blob([zipSync(files, { level: 0 }) as Uint8Array<ArrayBuffer>], {
      type: "application/zip",
    })
  );
}
/** Adds what is missing here, and returns the settings that were saved along with it. */
export async function restoreBackup(
  file: File
): Promise<MeasurementContext | undefined> {
  if (file.size > BACKUP_LIMIT)
    throw new Error("読み込めるバックアップは512 MiBまでです");
  let total = 0;
  const files = unzipSync(new Uint8Array(await file.arrayBuffer()), {
    filter: (entry) => {
      total += entry.originalSize;
      if (total > BACKUP_LIMIT)
        throw new Error("読み込めるバックアップは512 MiBまでです");
      return true;
    },
  });
  if (!files["manifest.json"] || !files["data.json"])
    throw new Error("このアプリのバックアップではありません");
  const manifest = JSON.parse(strFromU8(files["manifest.json"]));
  if (manifest.version !== 1 || manifest.scope !== "this-browser-cache")
    throw new Error("対応していないバックアップです");
  for (const [path, hash] of Object.entries(manifest.hashes))
    if (!files[path] || (await sha256(files[path].slice().buffer)) !== hash)
      throw new Error("バックアップが壊れています");
  const data = JSON.parse(strFromU8(files["data.json"])) as {
    version: number;
    results: AnalysisResult[];
    captures: LocalCapture[];
    experiments: Experiment[];
    observations?: AmbientObservation[];
    context?: MeasurementContext;
  };
  if (
    ![1, 2, 3].includes(data.version) ||
    !Array.isArray(data.results) ||
    !Array.isArray(data.captures) ||
    !Array.isArray(data.experiments) ||
    (data.version > 1 && !Array.isArray(data.observations))
  )
    throw new Error("データ形式が不正です");
  const uuid = /^[0-9a-f-]{36}$/i;
  const observations = data.version > 1 ? (data.observations ?? []) : [];
  for (const r of data.results)
    if (
      !uuid.test(r.id) ||
      r.schemaVersion !== 1 ||
      !Array.isArray(r.response) ||
      !r.context?.profile ||
      !r.quality
    )
      throw new Error("測定データが不正です");
  for (const observation of observations)
    if (
      !uuid.test(observation.id) ||
      observation.schemaVersion !== 1 ||
      observation.spectrumUnit !== "dBFS/Hz" ||
      !uuid.test(observation.localCaptureId) ||
      !observation.context?.profile ||
      !Number.isFinite(observation.durationSeconds) ||
      observation.durationSeconds <= 0 ||
      !Number.isFinite(observation.sampleRate) ||
      observation.sampleRate < 8000 ||
      observation.sampleRate > 384000 ||
      !Number.isFinite(observation.rmsDBFS) ||
      !Number.isFinite(observation.peakDBFS) ||
      !Number.isSafeInteger(observation.clippedSamples) ||
      observation.clippedSamples < 0 ||
      !Array.isArray(observation.reasons) ||
      !observation.reasons.every((reason) => typeof reason === "string") ||
      !Array.isArray(observation.spectrum) ||
      !observation.spectrum.every(
        (point) =>
          Number.isFinite(point.hz) &&
          point.hz > 0 &&
          point.hz <= observation.sampleRate / 2 &&
          Number.isFinite(point.db)
      )
    )
      throw new Error("環境音データが不正です");
  for (const c of data.captures) {
    if (
      !uuid.test(c.id) ||
      !Number.isSafeInteger(c.chunkCount) ||
      c.chunkCount < 0 ||
      c.chunkCount > 10000
    )
      throw new Error("録音情報が不正です");
    for (let i = 0; i < c.chunkCount; i++)
      if (
        !files[`pcm/${c.id}/${i}.f32`] ||
        !manifest.hashes[`pcm/${c.id}/${i}.f32`]
      )
        throw new Error("バックアップに録音の一部がありません");
  }
  // All hashes and references are checked before writing. Existing IDs remain immutable.
  for (const r of data.results)
    if (!(await getLocal("results", r.id))) {
      const details = files[`details/${r.id}.json`];
      // Up to version 2 the details were part of the result itself.
      await saveResult({
        ...r,
        ...(details && (JSON.parse(strFromU8(details)) as AnalysisDetails)),
      });
    }
  for (const c of data.captures)
    if (!(await getLocal("captures", c.id))) {
      for (let i = 0; i < c.chunkCount; i++)
        await putLocal(
          "chunks",
          `${c.id}:${i}`,
          files[`pcm/${c.id}/${i}.f32`].slice().buffer
        );
      await putLocal("captures", c.id, {
        ...c,
        status: c.status === "recording" ? "interrupted" : c.status,
      });
    }
  for (const e of data.experiments)
    if (!(await getLocal("experiments", e.id)))
      await putLocal("experiments", e.id, e);
  for (const observation of observations)
    if (!(await getLocal("observations", observation.id)))
      await putLocal("observations", observation.id, observation);
  return Array.isArray(data.context?.room?.speakers) ? data.context : undefined;
}
