import { useCallback, useEffect, useState } from "react";
import { download } from "./export";
import { hasNative, native, type StimulusRecord } from "./native";
import type { MeasurementContext } from "./types";

const mediaProfiles = [
  {
    value: "stereo",
    label: "Stereo",
    detail: "2ch PCM / AAC",
  },
  {
    value: "multiCh",
    label: "Multi Ch In",
    detail: "AVPlayer対応のマルチチャンネルPCM / Apple Lossless素材",
  },
  {
    value: "dolbyAtmos",
    label: "Dolby Atmos",
    detail: "Dolby Digital Plus JOC (E-AC-3)等の対応素材",
  },
] as const;

/** Test media kept by the iPhone app and sent to the Apple TV when measuring. */
export function StimulusPanel({
  context,
  task,
}: {
  context: MeasurementContext;
  task: (fn: () => Promise<void>) => void;
}) {
  const [records, setRecords] = useState<StimulusRecord[]>([]),
    [selected, setSelected] = useState(""),
    [method, setMethod] = useState(""),
    [route, setRoute] = useState(""),
    [mediaProfile, setMediaProfile] =
      useState<(typeof mediaProfiles)[number]["value"]>("stereo"),
    [markers, setMarkers] = useState(false),
    [status, setStatus] = useState("");
  const available = hasNative();
  const reload = useCallback(async () => {
    if (available) setRecords(await native<StimulusRecord[]>("stimulus.list"));
  }, [available]);
  useEffect(() => {
    void reload().catch((e) =>
      setStatus(e instanceof Error ? e.message : String(e))
    );
  }, [reload]);
  const record = records.find((r) => r.id === selected);
  return (
    <section className="panel">
      <h2>Apple TVの検証素材</h2>
      <p className="muted">
        選択中の {context.speakerId}{" "}
        に対応するテスト素材をこのiPhoneに登録します。作成時のスイープ設定・基準スピーカーを一致させてください。測定の時にApple
        TVへ送ります。有料コーデックや外部素材は同梱しません。
      </p>
      {!available && (
        <p className="muted">素材の登録はiPhoneアプリの中で使えます。</p>
      )}
      <label>
        音源形式
        <select
          value={mediaProfile}
          onChange={(e) =>
            setMediaProfile(e.target.value as typeof mediaProfile)
          }
        >
          {mediaProfiles.map((profile) => (
            <option key={profile.value} value={profile.value}>
              {profile.label} — {profile.detail}
            </option>
          ))}
        </select>
      </label>
      <p className="muted">
        形式は登録者の申告です。再生経路と実際のチャンネル分離を確認してから検証済みにします。
      </p>
      <div className="actions">
        <button
          type="button"
          onClick={() =>
            download(
              "stimulus-context.json",
              JSON.stringify(context, null, 2),
              "application/json"
            )
          }
        >
          素材作成用の条件 JSON
        </button>
        <button
          type="button"
          disabled={!available}
          onClick={() =>
            task(async () => {
              const added = await native<StimulusRecord>("stimulus.import", {
                mediaProfile,
                context,
              });
              await reload();
              setSelected(added.id);
              setStatus(
                `${mediaProfiles.find((x) => x.value === added.mediaProfile)?.label}素材を登録しました。測定画面の検証モードで割り当てを確認してください。`
              );
            })
          }
        >
          MP4 / M4A / MOV / EC3 を登録
        </button>
      </div>
      <label>
        素材
        <select value={selected} onChange={(e) => setSelected(e.target.value)}>
          <option value="">選択してください</option>
          {records.map((r) => (
            <option key={r.id} value={r.id}>
              {r.filename} · {r.context.speakerId} ·{" "}
              {r.channelMappingVerified ? "検証済み" : "未検証"}
            </option>
          ))}
        </select>
      </label>
      <label>
        検証した経路・設定
        <input
          value={route}
          onChange={(e) => setRoute(e.target.value)}
          placeholder="Apple TV → AVC-A110 / HDMI入力 / Sound Mode / Continuous Audio"
        />
      </label>
      <label>
        確認方法と結果（20文字以上）
        <textarea
          value={method}
          onChange={(e) => setMethod(e.target.value)}
          placeholder="対象スピーカーだけから再生されること、他chへの漏れ、AVR設定、マーカー再現性を記録"
        />
      </label>
      <label className="checkbox-label">
        <input
          type="checkbox"
          checked={markers}
          onChange={(e) => setMarkers(e.target.checked)}
        />
        前後の時間基準マーカーと対象chの分離を実際に確認した
      </label>
      <button
        type="button"
        disabled={
          !available ||
          !record ||
          method.length < 20 ||
          route.length < 5 ||
          !markers
        }
        onClick={() =>
          task(async () => {
            if (!record) return;
            await native("stimulus.validate", {
              id: record.id,
              evidence: {
                speakers: [context.speakerId],
                method,
                route,
                markersVerified: markers,
                mediaProfile: record.mediaProfile,
              },
            });
            await reload();
            setStatus(
              `${context.speakerId} の検証記録を保存しました。経路・設定が変わったら再検証してください。`
            );
          })
        }
      >
        この経路での検証記録を保存
      </button>
      <output aria-live="polite">{status}</output>
    </section>
  );
}
