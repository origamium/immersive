import type {
  AmbientObservation,
  AnalysisDetails,
  AnalysisResult,
  Experiment,
  LocalCapture,
} from "./types";

const DB = "immersive-acoustics-v1";
export function captureTabId() {
  let id = sessionStorage.getItem("acoustic-tab-id");
  if (!id) {
    id = crypto.randomUUID();
    sessionStorage.setItem("acoustic-tab-id", id);
  }
  return id;
}
export async function recoverCaptures() {
  const tab = captureTabId();
  for (const capture of await localCaptures()) {
    if (
      capture.status === "recording" &&
      (capture.ownerTabId === tab ||
        Date.now() - Date.parse(capture.createdAt) > 125000)
    ) {
      await putLocal("captures", capture.id, {
        ...capture,
        status: "interrupted",
        reason: "録音中に画面が閉じました",
      });
    }
  }
}
export function openLocal(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB, 3);
    request.onupgradeneeded = () => {
      for (const name of [
        "results",
        "captures",
        "chunks",
        "experiments",
        "settings",
        "observations",
        "details",
      ])
        if (!request.result.objectStoreNames.contains(name))
          request.result.createObjectStore(name);
    };
    request.onsuccess = () => {
      request.result.onversionchange = () => request.result.close();
      resolve(request.result);
    };
    request.onerror = () => reject(request.error);
  });
}
export async function putLocal(store: string, key: string, value: unknown) {
  const db = await openLocal();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(store, "readwrite");
      tx.objectStore(store).put(value, key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error ?? new Error("保存が中断されました"));
    });
  } finally {
    db.close();
  }
}
export async function getLocal<T>(
  store: string,
  key: string
): Promise<T | undefined> {
  const db = await openLocal();
  try {
    return await new Promise((resolve, reject) => {
      const r = db.transaction(store).objectStore(store).get(key);
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
  } finally {
    db.close();
  }
}
export async function listLocal<T>(store: string): Promise<T[]> {
  const db = await openLocal();
  try {
    return await new Promise((resolve, reject) => {
      const r = db.transaction(store).objectStore(store).getAll();
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
  } finally {
    db.close();
  }
}
export async function removeLocal(
  store: string,
  keys: IDBValidKey | IDBKeyRange
) {
  const db = await openLocal();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(store, "readwrite");
      tx.objectStore(store).delete(keys);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}
export const localResults = () => listLocal<AnalysisResult>("results");
/** The curves behind a result are kept apart, so that the list of results stays small. */
export async function saveResult(result: AnalysisResult) {
  const {
    impulse,
    waterfall,
    early,
    groupDelay,
    spectrogram,
    distortion,
    noiseFloor,
    ...summary
  } = result;
  const details: AnalysisDetails = {
    impulse,
    waterfall,
    early,
    groupDelay,
    spectrogram,
    distortion,
    noiseFloor,
  };
  await putLocal("details", result.id, details);
  await putLocal("results", result.id, summary);
}
export async function withDetails(
  result: AnalysisResult
): Promise<AnalysisResult> {
  return {
    ...result,
    ...(await getLocal<AnalysisDetails>("details", result.id)),
  };
}
export async function removeCapture(id: string) {
  await removeLocal(
    "chunks",
    IDBKeyRange.bound(`${id}:`, `${id};`, false, true)
  );
  await removeLocal("captures", id);
}
export async function removeResult(result: AnalysisResult) {
  await removeLocal("results", result.id);
  await removeLocal("details", result.id);
  if (result.localCaptureId) await removeCapture(result.localCaptureId);
}
export const localCaptures = () => listLocal<LocalCapture>("captures");
export const localExperiments = () => listLocal<Experiment>("experiments");
export const localObservations = () =>
  listLocal<AmbientObservation>("observations");
export async function sha256(bytes: ArrayBuffer): Promise<string> {
  return Array.from(
    new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))
  )
    .map((x) => x.toString(16).padStart(2, "0"))
    .join("");
}
