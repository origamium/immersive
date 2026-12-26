import { NativeAvrClient } from "../avr/client";
import { acquireAvr } from "../avr/measurement";
import { Recorder } from "./capture";
import { putLocal } from "./local";
import { analyzeLocalCapture } from "./localAnalysis";
import { linkRequest, native, type StimulusRecord } from "./native";
import type { AnalysisResult, LocalCapture, MeasurementContext } from "./types";

/** The link protocol names the file by `sha256`; the stored record calls it `id`. */
export const assetManifest = (a: StimulusRecord) => ({
  sha256: a.id,
  mediaProfile: a.mediaProfile,
  context: a.context,
  channelMappingVerified: a.channelMappingVerified,
  validation: a.validation ?? null,
});

export const pause = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal.aborted) {
      reject(new Error("測定を停止しました"));
      return;
    }
    const abort = () => {
      clearTimeout(timer);
      reject(new Error("測定を停止しました"));
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", abort);
      resolve();
    }, ms);
    signal.addEventListener("abort", abort, { once: true });
  });

/**
 * Plays verified media on a paired Apple TV over the local network and records it in this app.
 * Analysis runs here; nothing leaves the iPhone.
 */
export async function runMeasurement(options: {
  endpoint: string;
  context: MeasurementContext;
  inputId?: string;
  inputChannel?: number;
  assetId?: string;
  validationOnly?: boolean;
  signal: AbortSignal;
  onState: (state: string) => void;
  onLevel: (db: number) => void;
  onCapture: (capture: LocalCapture) => void;
  onResult: (result: AnalysisResult) => Promise<void>;
}) {
  const { endpoint, signal, onState } = options;
  const context = structuredClone(options.context);
  context.acquisition = { mode: "endpoint" };
  if (context.profile.route === "apple-tv") {
    context.profile.settings["Asset mapping"] = options.validationOnly
      ? "trial"
      : "verified";
    context.profile.settings["Asset ID"] = options.assetId ?? "";
  }
  if (!endpoint) throw new Error("ペアリング済みの再生端末を選択してください");
  if (context.inputGain === "未確認" || context.amplifierVolume === "未確認")
    throw new Error("入力ゲインとアンプ音量を測定条件に記録してください");
  let asset: StimulusRecord | undefined;
  if (context.profile.route === "apple-tv") {
    if (!options.assetId)
      throw new Error("Apple TVで再生する素材を選んでください");
    asset = (await native<StimulusRecord[]>("stimulus.list")).find(
      (s) => s.id === options.assetId
    );
    if (!asset) throw new Error("素材がこのiPhoneにありません");
    onState("Apple TVへ素材を送信中");
    await native("stimulus.push", { id: asset.id, endpoint });
  }
  let interrupted: string | undefined;
  const recorder = new Recorder(options.onLevel, (reason) => {
    interrupted = reason;
  });
  let playing = false,
    leaseTimer: ReturnType<typeof setInterval> | undefined,
    renewal = false;
  let capture: LocalCapture | undefined;
  let avrGuard: Awaited<ReturnType<typeof acquireAvr>> = null;
  let avrTimer: ReturnType<typeof setInterval> | undefined;
  let avrRenewal: Promise<void> | undefined;
  const halt = async () => {
    clearInterval(leaseTimer);
    if (playing || capture) await linkRequest(endpoint, "stop").catch(() => {});
    playing = false;
  };
  const finishAvr = async () => {
    clearInterval(avrTimer);
    await avrRenewal;
    if (!avrGuard) return;
    const observation = await avrGuard.finish();
    avrGuard = null;
    if (capture) capture.context.avrObservation = observation;
    if (observation.interrupted)
      interrupted = observation.reason ?? "AVR条件が変化しました";
  };
  try {
    for (let repeat = 0; repeat < context.profile.repeats; repeat++) {
      if (signal.aborted) throw new Error("測定を停止しました");
      const pass = `測定 ${repeat + 1}/${context.profile.repeats}`;
      onState(`${pass} · AVR条件を確認`);
      avrGuard = await acquireAvr(new NativeAvrClient(), context, signal);
      if (avrGuard)
        avrTimer = setInterval(() => {
          if (avrRenewal || !avrGuard || interrupted) return;
          avrRenewal = avrGuard
            .renew()
            .catch((error) => {
              interrupted =
                error instanceof Error ? error.message : String(error);
            })
            .finally(() => {
              avrRenewal = undefined;
            });
        }, 4000);
      onState(`${pass} · マイク準備`);
      capture = await recorder.start(context, options.inputId, {
        inputChannel: options.inputChannel ?? context.input?.channel ?? 1,
        purpose: "sweep",
        analysisOwner: "browser",
      });
      await putLocal("captures", capture.id, capture);
      // WebKit can run voice processing for the first seconds of a capture even when it is
      // turned off (reported on macOS: https://github.com/musetric/musetric/issues/1872).
      onState(`${pass} · マイクの安定を待っています`);
      await pause(7000, signal);
      onState(`${pass} · 再生端末を準備`);
      const ready = await linkRequest<{ ready?: boolean }>(
        endpoint,
        "prepare",
        {
          kind: "acoustic",
          context: capture.context,
          asset: asset ? assetManifest(asset) : null,
          validationOnly: options.validationOnly ?? false,
        }
      );
      if (!ready.ready) throw new Error("再生端末を準備できません");
      if (interrupted) throw new Error(interrupted);
      // Playback must acknowledge start; preparation alone never proves emitted audio.
      const started = await linkRequest<{ playing?: boolean }>(
        endpoint,
        "start"
      );
      if (!started.playing) throw new Error("再生開始に失敗しました");
      playing = true;
      let leaseError: string | undefined;
      leaseTimer = setInterval(() => {
        if (renewal || signal.aborted || interrupted) return;
        renewal = true;
        void linkRequest(endpoint, "renew")
          .catch((error) => {
            leaseError = error instanceof Error ? error.message : String(error);
          })
          .finally(() => {
            renewal = false;
          });
      }, 1000);
      onState(`${pass} · スイープ収録中`);
      for (
        let i = 0;
        i < Math.ceil((context.profile.sweepSeconds + 7) * 2);
        i++
      ) {
        await pause(500, signal);
        if (interrupted || leaseError)
          throw new Error(interrupted ?? leaseError);
      }
      clearInterval(leaseTimer);
      const completed = await recorder.stop();
      await finishAvr();
      await halt();
      if (completed) capture = completed;
      if (interrupted) throw new Error(interrupted);
      if (!completed || completed.status !== "complete")
        throw new Error(completed?.reason ?? "録音が完了しませんでした");
      await putLocal("captures", completed.id, completed);
      options.onCapture(completed);
      onState(`${pass} · この端末で解析中`);
      const result = await analyzeLocalCapture(completed, signal, (s) =>
        onState(`${pass} · ${s}`)
      );
      await options.onResult(result);
      capture = undefined;
    }
    onState("測定完了 · 結果はこのiPhoneに保存しました");
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    await halt();
    const partial = await recorder.stop(reason);
    if (partial) capture = partial;
    await finishAvr().catch(() => {});
    // A fully recorded capture stays complete, so 「原音から再解析」 is offered, as in the browser path.
    const cutShort = !capture || capture.status !== "complete" || !!interrupted;
    onState(
      signal.aborted
        ? "停止しました。保存済みの原音は履歴に残ります。"
        : `${cutShort ? "測定を中断しました" : "解析に失敗しました"}: ${reason}`
    );
    if (capture) {
      const saved: LocalCapture = {
        ...capture,
        status: cutShort ? "interrupted" : capture.status,
        reason,
      };
      await putLocal("captures", saved.id, saved);
      options.onCapture(saved);
    }
    throw error;
  } finally {
    clearInterval(leaseTimer);
    clearInterval(avrTimer);
  }
}
