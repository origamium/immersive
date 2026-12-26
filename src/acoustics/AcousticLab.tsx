import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import {
  comparisonWarnings,
  eqSuggestions,
  parseResponse,
  responseDistance,
  smooth,
  subBehindSeat,
  waterfallTop,
} from "./analysis";
import { ImpulseChart, ResponseChart, Waterfall } from "./Charts";
import { captureWav, Recorder } from "./capture";
import { DevicesPanel } from "./DevicesPanel";
import standardSweep from "./default-stimuli.json";
import { initialContext } from "./defaults";
import {
  download,
  exportBackup,
  reportHTML,
  restoreBackup,
  resultCSV,
} from "./export";
import { impulseResult } from "./impulse";
import {
  getLocal,
  localCaptures,
  localExperiments,
  localObservations,
  localResults,
  putLocal,
  recoverCaptures,
  sha256,
} from "./local";
import { MicrophoneNotice } from "./MicrophoneNotice";
import { runMeasurement } from "./measurement";
import { isSM58, microphoneQuality } from "./microphones";
import {
  hasNative,
  type LinkEndpoint,
  native,
  type StimulusRecord,
} from "./native";
import { ObservationsPanel } from "./ObservationsPanel";
import { isIOSCaptureHost } from "./platform";
import { RepeatabilityPanel } from "./RepeatabilityPanel";
import { RoomPanel } from "./RoomPanel";
import { StandingModesPanel } from "./StandingModesPanel";
import { StimulusPanel } from "./StimulusPanel";
import type {
  AmbientObservation,
  AnalysisResult,
  Experiment,
  LocalCapture,
  MeasurementContext,
} from "./types";
import "./acoustics.css";
const WaterfallView = lazy(() => import("./WaterfallView"));
const AvrPanel = lazy(() =>
  import("../avr/AvrPanel").then((m) => ({ default: m.AvrPanel }))
);
const tabs = [
  "測定",
  "解析",
  "比較・履歴",
  "部屋・機材",
  "AVR",
  "接続",
] as const;
type Tab = (typeof tabs)[number];
const qualityName = {
  verified: "条件検証済み",
  relative: "相対評価",
  invalid: "測定無効",
};
const speakerMap: Record<string, [number, number]> = {
  FL: [23, 18],
  FR: [77, 18],
  C: [50, 15],
  LFE: [10, 34],
  SL: [12, 57],
  SR: [88, 57],
  SBL: [23, 85],
  SBR: [77, 85],
  TFL: [36, 33],
  TFR: [64, 33],
  TML: [36, 54],
  TMR: [64, 54],
  TRL: [36, 75],
  TRR: [64, 75],
};
/** A subwoofer sweep stops far below 20 kHz; show only the band it covers. */
const chartMaxHz = (...results: AnalysisResult[]) =>
  results.every((r) => r.source === "sweep" && r.context.profile.endHz <= 500)
    ? 500
    : 20000;
const message = (error: unknown) =>
  error instanceof Error
    ? error.message
    : typeof error === "object" && error && "message" in error
      ? String(error.message)
      : String(error);

export function AcousticLab() {
  const iosCaptureHost = isIOSCaptureHost();
  const [observations, setObservations] = useState<AmbientObservation[]>([]);
  const [validationOnly, setValidationOnly] = useState(false);
  const [tab, setTab] = useState<Tab>("測定"),
    [context, setContext] = useState(initialContext),
    [loaded, setLoaded] = useState(false);
  const [results, setResults] = useState<AnalysisResult[]>([]),
    [captures, setCaptures] = useState<LocalCapture[]>([]),
    [experiments, setExperiments] = useState<Experiment[]>([]);
  const [selected, setSelected] = useState(""),
    [compareId, setCompareId] = useState(""),
    [fraction, setFraction] = useState(12);
  const [status, setStatus] = useState(
      "測定するスピーカーと再生端末を選択してください"
    ),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false),
    [recording, setRecording] = useState(false),
    [level, setLevel] = useState(-160);
  const [endpoints, setEndpoints] = useState<LinkEndpoint[]>([]),
    [stimuli, setStimuli] = useState<StimulusRecord[]>([]),
    [target, setTarget] = useState(""),
    [inputId, setInputId] = useState(""),
    [inputs, setInputs] = useState<MediaDeviceInfo[]>([]),
    [assetId, setAssetId] = useState("");
  const [hypothesis, setHypothesis] = useState(""),
    [change, setChange] = useState(""),
    [notes, setNotes] = useState(""),
    [search, setSearch] = useState("");
  const abort = useRef<AbortController | null>(null),
    manual = useRef<Recorder | null>(null);
  const refreshLocal = useCallback(async () => {
    const [r, c, e, o] = await Promise.all([
      localResults(),
      localCaptures(),
      localExperiments(),
      localObservations(),
    ]);
    setResults(
      r
        .map(microphoneQuality)
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    );
    setCaptures(c.sort((a, b) => b.createdAt.localeCompare(a.createdAt)));
    setExperiments(e);
    setObservations(o.sort((a, b) => b.createdAt.localeCompare(a.createdAt)));
  }, []);
  const refresh = useCallback(async () => {
    await refreshLocal();
    if (!hasNative()) return;
    const [e, st] = await Promise.all([
      native<LinkEndpoint[]>("link.endpoints"),
      native<StimulusRecord[]>("stimulus.list"),
    ]);
    setEndpoints(e);
    setStimuli(st);
  }, [refreshLocal]);
  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const c = await getLocal<MeasurementContext>("settings", "context");
        if (!active) return;
        if (c) setContext(c);
        await refreshLocal();
        await recoverCaptures();
        await refreshLocal();
        setLoaded(true);
      } catch (e) {
        setError(message(e));
      }
    })();
    return () => {
      active = false;
    };
  }, [refreshLocal]);
  useEffect(() => {
    if (loaded)
      void putLocal("settings", "context", context).catch((e) =>
        setError(message(e))
      );
  }, [context, loaded]);
  useEffect(() => {
    if (iosCaptureHost && context.profile.route !== "apple-tv") {
      setContext({
        ...context,
        profile: { ...context.profile, route: "apple-tv" },
      });
    }
  }, [context, iosCaptureHost]);
  useEffect(() => {
    void refresh().catch((e) => setError(message(e)));
    if (!hasNative()) return;
    const timer = setInterval(() => {
      if (document.visibilityState === "visible" && !recording)
        void refresh().catch(() => {});
    }, 5000);
    return () => clearInterval(timer);
  }, [refresh, recording]);
  useEffect(
    () => () => {
      abort.current?.abort();
      void manual.current?.stop("画面を終了しました");
    },
    []
  );
  useEffect(() => {
    if (!selected && results[0]) setSelected(results[0].id);
  }, [selected, results]);
  const task = (fn: () => Promise<void>) => {
    setError("");
    setBusy(true);
    void fn()
      .catch((e) => setError(message(e)))
      .finally(() => setBusy(false));
  };
  const result = results.find((r) => r.id === selected),
    comparison = results.find((r) => r.id === compareId);
  const usableDevices = endpoints.filter((d) => d.paired);
  const speakerStimuli = stimuli.filter(
    (s) => s.context.speakerId === context.speakerId
  );
  // The sweep files shipped in the iPhone app cover the front pair and the subwoofer.
  const standard = hasNative()
    ? standardSweep.assets.find((a) => a.speakerId === context.speakerId)
    : undefined;
  // A file chosen for another speaker never carries over.
  const speakerAsset = speakerStimuli.some((s) => s.id === assetId)
    ? assetId
    : "";
  const saveResult = async (r: AnalysisResult) => {
    await putLocal("results", r.id, r);
    setSelected(r.id);
    setTab("解析");
    await refreshLocal();
  };
  const importResponse = async (file: File) => {
    if (file.size > 20 * 1024 * 1024)
      throw new Error("応答ファイルは20 MiB以下にしてください");
    const bytes = await file.arrayBuffer(),
      text = new TextDecoder().decode(bytes),
      digest = await sha256(bytes);
    const r: AnalysisResult = {
      schemaVersion: 1,
      id: crypto.randomUUID(),
      sessionId: crypto.randomUUID(),
      createdAt: new Date().toISOString(),
      version: "web-import/1.0.0",
      source: "frequency-import",
      title: file.name,
      context: structuredClone(context),
      response: parseResponse(text),
      quality: {
        level: "relative",
        reasons: [
          "外部周波数応答。原音・時刻基準・入力処理を検証していません。",
          `SHA-256 ${digest}`,
        ],
        snrDB: null,
        clippedSamples: 0,
        driftPPM: null,
      },
      delaySeconds: null,
      rawArtifactId: null,
    };
    await saveResult(r);
  };
  const selectAsset = (id: string) => {
    if (!standard || id !== standard.sha256) {
      // The TV plays a file only under the sweep settings it was registered with.
      const encoded = stimuli.find((s) => s.id === id)?.context;
      if (encoded) {
        const { sampleRate, bitDepth, amplitudeDBFS } = encoded.profile;
        const { sweepSeconds, startHz, endHz } = encoded.profile;
        setContext({
          ...context,
          referenceSpeaker: encoded.referenceSpeaker,
          profile: {
            ...context.profile,
            sampleRate,
            bitDepth,
            amplitudeDBFS,
            sweepSeconds,
            startHz,
            endHz,
          },
        });
      }
      setAssetId(id);
      return;
    }
    task(async () => {
      const { sampleRate, bitDepth, amplitudeDBFS, sweepSeconds } =
        standardSweep;
      const { startHz, endHz, referenceSpeaker } = standard;
      const next: MeasurementContext = {
        ...context,
        referenceSpeaker,
        timingVerified: false,
        profile: {
          ...context.profile,
          sampleRate,
          bitDepth,
          amplitudeDBFS,
          sweepSeconds,
          startHz,
          endHz,
        },
      };
      const record =
        stimuli.find((s) => s.id === id) ??
        (await native<StimulusRecord>("stimulus.addBundled", {
          filename: standard.filename,
          mediaProfile: standard.mediaProfile,
          context: next,
        }));
      await refresh();
      setContext(next);
      setAssetId(record.id);
      if (!record.channelMappingVerified) setValidationOnly(true);
    });
  };
  const start = () =>
    task(async () => {
      const controller = new AbortController();
      abort.current = controller;
      setRecording(true);
      try {
        await runMeasurement({
          endpoint: target,
          context,
          inputId,
          assetId: speakerAsset,
          validationOnly,
          signal: controller.signal,
          onState: setStatus,
          onLevel: setLevel,
          onCapture: () => {
            void refreshLocal();
          },
          onResult: async (r) => {
            await putLocal("results", r.id, r);
            setSelected(r.id);
            await refreshLocal();
          },
        });
      } finally {
        setRecording(false);
        abort.current = null;
        await refresh();
      }
    });
  const stop = () => {
    abort.current?.abort();
    if (manual.current)
      task(async () => {
        const saved = await manual.current?.stop();
        manual.current = null;
        setRecording(false);
        if (saved)
          setStatus(
            saved.status === "complete"
              ? "原音を端末に保存しました"
              : (saved.reason ?? "録音中断")
          );
        await refreshLocal();
      });
  };
  const startManual = () =>
    task(async () => {
      const recorder = new Recorder(setLevel, (reason) => {
        setError(reason);
        setStatus(`収録を中断しました: ${reason}`);
        setRecording(false);
        setTimeout(() => {
          void refreshLocal();
        }, 2300);
      });
      manual.current = recorder;
      await recorder.start(context, inputId, {
        purpose: "manual",
        analysisOwner: "browser",
        inputChannel: context.input?.channel ?? 1,
      });
      setRecording(true);
      setStatus("原音を収録中 · 完了したら停止してください");
    });
  return (
    <div className="acoustic-app">
      <aside className="sidebar">
        <a
          className="brand"
          href="/"
          onClick={(e) => {
            e.preventDefault();
            setTab("測定");
          }}
        >
          <span className="brand-mark">◉</span>
          <span>
            IMMERSIVE<small>ACOUSTIC LAB</small>
          </span>
        </a>
        <nav aria-label="メインナビゲーション">
          {tabs.map((name, i) => (
            <button
              type="button"
              key={name}
              className={tab === name ? "active" : ""}
              aria-current={tab === name ? "page" : undefined}
              disabled={recording && name !== "測定"}
              onClick={() => setTab(name)}
            >
              <span className="nav-icon">
                {["◎", "∿", "≋", "⌑", "⏻", "⌁"][i]}
              </span>
              {name}
            </button>
          ))}
        </nav>
        <div className="sidebar-bottom">
          <button
            type="button"
            disabled={recording}
            onClick={() => window.location.assign("/visualizer")}
          >
            ビジュアライザー ↗
          </button>
        </div>
      </aside>
      <div className="workspace">
        <header className="topbar">
          <span>
            <strong>{context.room.name}</strong>
          </span>
          <span className="muted">
            {results.length}件 <span className="separator">/</span>{" "}
            {context.profile.purpose.toUpperCase()}
          </span>
        </header>
        <main>
          {error && (
            <div className="alert" role="alert">
              <span>{error}</span>
              <button
                type="button"
                aria-label="エラーを閉じる"
                onClick={() => setError("")}
              >
                ×
              </button>
            </div>
          )}
          {tab === "測定" && (
            <>
              <div className="section-heading">
                <div>
                  <h1>部屋の音響特性を測定</h1>
                </div>
                <span className="badge">{context.profile.name}</span>
              </div>
              <div className="measurement-grid">
                {!iosCaptureHost && (
                  <div className="note" role="note">
                    収録と再生開始はAcoustic Lab iOSアプリで行います。
                  </div>
                )}
                <section className="panel speaker-panel">
                  <div className="panel-heading">
                    <h2>測定するスピーカー</h2>
                    <span className="muted">{context.speakerId}</span>
                  </div>
                  <div className="speaker-map">
                    <div className="screen-line">FRONT</div>
                    {context.room.speakers.map((s) => {
                      const [left, top] =
                        s.id === "LFE" && subBehindSeat(context.room)
                          ? [50, 73]
                          : (speakerMap[s.id] ?? [50, 50]);
                      return (
                        <button
                          type="button"
                          key={s.id}
                          disabled={recording}
                          className={`speaker ${s.id === context.speakerId ? "selected" : ""} ${s.inputChannel === null ? "height" : ""}`}
                          style={{ left: `${left}%`, top: `${top}%` }}
                          onClick={() =>
                            setContext({ ...context, speakerId: s.id })
                          }
                          aria-pressed={s.id === context.speakerId}
                        >
                          {s.id}
                          <small>
                            {s.id.startsWith("T")
                              ? "HEIGHT"
                              : s.id === "LFE"
                                ? "SUB"
                                : "BED"}
                          </small>
                        </button>
                      );
                    })}
                    <span
                      role="img"
                      className="listener-symbol"
                      aria-label="リスナー"
                    >
                      ◉
                    </span>
                  </div>
                  <p className="muted">
                    ● 床面 <span className="amber">● 高さ</span>
                  </p>
                </section>
                <section className="panel capture-panel">
                  <h2>
                    {context.speakerId}{" "}
                    <span className="muted">
                      / {context.profile.repeats} passes
                    </span>
                  </h2>
                  <dl className="stats">
                    <div>
                      <dt>ESS</dt>
                      <dd>
                        {context.profile.sweepSeconds}
                        <small> s</small>
                      </dd>
                    </div>
                    <div>
                      <dt>要求レート</dt>
                      <dd>
                        {context.profile.sampleRate / 1000}
                        <small> kHz</small>
                      </dd>
                    </div>
                    <div>
                      <dt>信号レベル</dt>
                      <dd>
                        {context.profile.amplitudeDBFS}
                        <small> dBFS</small>
                      </dd>
                    </div>
                  </dl>
                  <label>
                    再生端末
                    <select
                      disabled={!iosCaptureHost || recording}
                      value={target}
                      onChange={(e) => setTarget(e.target.value)}
                    >
                      <option value="">ペアリング済みのApple TVを選択</option>
                      {usableDevices.map((d) => (
                        <option key={d.id} value={d.id}>
                          {d.name}
                        </option>
                      ))}
                    </select>
                  </label>
                  {iosCaptureHost && (
                    <label>
                      録音入力
                      <select
                        disabled={recording}
                        value={inputId}
                        onChange={(e) => setInputId(e.target.value)}
                      >
                        <option value="">この端末の既定マイク</option>
                        {inputs.map((d) => (
                          <option value={d.deviceId} key={d.deviceId}>
                            {d.label || "マイク"}
                          </option>
                        ))}
                      </select>
                    </label>
                  )}
                  {iosCaptureHost && (
                    <button
                      type="button"
                      className="text-button"
                      disabled={busy || recording}
                      onClick={() =>
                        task(async () => {
                          const stream =
                            await navigator.mediaDevices.getUserMedia({
                              audio: true,
                            });
                          stream.getTracks().forEach((t) => {
                            t.stop();
                          });
                          setInputs(
                            (
                              await navigator.mediaDevices.enumerateDevices()
                            ).filter((d) => d.kind === "audioinput")
                          );
                        })
                      }
                    >
                      マイク一覧を更新
                    </button>
                  )}
                  {context.profile.route === "apple-tv" && (
                    <>
                      <label>
                        再生する素材
                        <select
                          disabled={recording}
                          value={speakerAsset}
                          onChange={(e) => selectAsset(e.target.value)}
                        >
                          <option value="">素材を選択</option>
                          {standard &&
                            !stimuli.some((s) => s.id === standard.sha256) && (
                              <option value={standard.sha256}>
                                標準スイープ · 未検証
                              </option>
                            )}
                          {speakerStimuli.map((s) => (
                            <option key={s.id} value={s.id}>
                              {s.id === standard?.sha256
                                ? "標準スイープ"
                                : s.filename}{" "}
                              ·{" "}
                              {s.channelMappingVerified ? "検証済み" : "未検証"}
                            </option>
                          ))}
                        </select>
                      </label>
                      <label className="checkbox-label">
                        <input
                          type="checkbox"
                          disabled={recording}
                          checked={validationOnly}
                          onChange={(e) => setValidationOnly(e.target.checked)}
                        />
                        素材のチャンネル検証モード（調整提案は無効）
                      </label>
                    </>
                  )}
                  {iosCaptureHost && (
                    <meter
                      className="level-meter"
                      aria-label="入力ピーク dBFS"
                      min={-80}
                      max={0}
                      value={Math.max(-80, Math.min(0, level))}
                    >
                      <i
                        style={{
                          width: `${Math.max(0, Math.min(100, ((level + 80) / 80) * 100))}%`,
                        }}
                      />
                    </meter>
                  )}
                  {iosCaptureHost && (
                    <p className="meter-label">
                      INPUT PEAK{" "}
                      <span>{level <= -150 ? "—" : level.toFixed(1)} dBFS</span>
                    </p>
                  )}
                  {iosCaptureHost && (
                    <button
                      type="button"
                      className={recording ? "danger primary" : "primary"}
                      disabled={!recording && (busy || !loaded)}
                      onClick={recording ? stop : start}
                    >
                      {recording ? "■ 測定を停止" : "◎ 測定を開始"}
                    </button>
                  )}
                  <output className="status" aria-live="polite">
                    {status}
                  </output>
                  {iosCaptureHost && (
                    <details>
                      <summary>手動で原音だけを収録</summary>
                      <p className="muted">
                        外部で同じESSと時間基準信号を再生する場合に使用。
                      </p>
                      <button
                        type="button"
                        disabled={recording || busy}
                        onClick={startManual}
                      >
                        原音の収録を開始
                      </button>
                    </details>
                  )}
                </section>
              </div>

              <section className="panel">
                <h2>既存の測定を取り込む</h2>
                <div className="actions">
                  <label className="file-button">
                    周波数応答 TXT / FRD / CSV
                    <input
                      type="file"
                      accept=".txt,.csv,.frd"
                      disabled={busy || recording}
                      onChange={(e) => {
                        const f = e.target.files?.[0];
                        if (f) task(() => importResponse(f));
                        e.target.value = "";
                      }}
                    />
                  </label>
                  <label className="file-button">
                    インパルス応答 WAV
                    <input
                      type="file"
                      accept=".wav"
                      disabled={busy || recording}
                      onChange={(e) => {
                        const f = e.target.files?.[0];
                        if (f)
                          task(async () => {
                            if (f.size > 512 * 1024 * 1024)
                              throw new Error(
                                "IRファイルは512 MiB以下にしてください"
                              );
                            const bytes = await f.arrayBuffer();
                            await saveResult(
                              impulseResult(
                                f.name,
                                bytes,
                                await sha256(bytes),
                                context
                              )
                            );
                          });
                        e.target.value = "";
                      }}
                    />
                  </label>
                </div>
                <p className="muted">REWのテキスト応答、モノラルIR WAV</p>
              </section>
            </>
          )}
          {tab === "解析" && (
            <>
              <div className="section-heading">
                <div>
                  <h1>解析</h1>
                </div>
                <select
                  aria-label="解析する測定"
                  value={selected}
                  onChange={(e) => setSelected(e.target.value)}
                >
                  <option value="">測定を選択</option>
                  {results.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.title}
                    </option>
                  ))}
                </select>
              </div>
              {result ? (
                <>
                  <div className="analysis-summary">
                    <span className={`badge ${result.quality.level}`}>
                      {qualityName[result.quality.level]}
                    </span>
                    <span>{new Date(result.createdAt).toLocaleString()}</span>
                    <span>
                      {result.context.speakerId} · {result.version}
                    </span>
                  </div>
                  <section className="panel">
                    <div className="panel-heading">
                      <h2>周波数応答</h2>
                      <label>
                        平滑化
                        <select
                          value={fraction}
                          onChange={(e) => setFraction(Number(e.target.value))}
                        >
                          <option value="0">なし</option>
                          {[48, 24, 12, 6, 3].map((n) => (
                            <option value={n} key={n}>
                              1/{n} octave
                            </option>
                          ))}
                        </select>
                      </label>
                    </div>
                    <ResponseChart
                      maxHz={chartMaxHz(result)}
                      supportedBand={
                        isSM58(result.context) ? [50, 15000] : undefined
                      }
                      curves={[
                        {
                          name: result.title,
                          points: smooth(result.response, fraction),
                        },
                        ...(result.context.profile.target.length
                          ? [
                              {
                                name: "Target",
                                points: result.context.profile.target,
                              },
                            ]
                          : []),
                      ]}
                    />
                    <p className="muted">相対レベル。絶対SPLではありません。</p>
                    <MicrophoneNotice context={result.context} />
                  </section>
                  <StandingModesPanel result={result} results={results} />
                  <div className="two-col">
                    <section className="panel">
                      <h2>測定の信頼性</h2>
                      <dl className="quality-grid">
                        <dt>SNR</dt>
                        <dd>{result.quality.snrDB?.toFixed(1) ?? "—"} dB</dd>
                        <dt>Clock drift</dt>
                        <dd>
                          {result.quality.driftPPM?.toFixed(2) ?? "—"} ppm
                        </dd>
                        <dt>Clipped samples</dt>
                        <dd>{result.quality.clippedSamples}</dd>
                        <dt>基準との到達差</dt>
                        <dd>
                          {result.delaySeconds == null
                            ? "未検証"
                            : `${(result.delaySeconds * 1000).toFixed(3)} ms`}
                        </dd>
                      </dl>
                      <ul>
                        {result.quality.reasons.map((reason) => (
                          <li key={reason}>{reason}</li>
                        ))}
                      </ul>
                    </section>
                    <section className="panel">
                      <h2>改善の候補</h2>
                      {eqSuggestions(result).length ? (
                        <>
                          <p>低域のカット候補</p>
                          <table>
                            <thead>
                              <tr>
                                <th>Hz</th>
                                <th>Gain</th>
                                <th>Q</th>
                              </tr>
                            </thead>
                            <tbody>
                              {eqSuggestions(result).map((p) => (
                                <tr key={p.hz}>
                                  <td>{p.hz.toFixed(1)}</td>
                                  <td>{p.gainDB.toFixed(1)} dB</td>
                                  <td>{p.q.toFixed(2)}</td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </>
                      ) : (
                        <p>
                          PEQ候補には、品質確認済みの測定、周波数校正、目標カーブが必要です。
                        </p>
                      )}
                    </section>
                  </div>
                  <RepeatabilityPanel current={result} results={results} />
                  {result.impulse && (
                    <section className="panel">
                      <h2>時間応答</h2>
                      <ImpulseChart points={result.impulse} />
                      <ImpulseChart points={result.impulse} etc />
                    </section>
                  )}
                  {result.waterfall && (
                    <section className="panel">
                      <h2>低域の減衰</h2>
                      <Suspense fallback={<p>読み込み中…</p>}>
                        <WaterfallView slices={result.waterfall} />
                      </Suspense>
                      <Waterfall slices={result.waterfall} />
                    </section>
                  )}
                  {result.decay && (
                    <section className="panel">
                      <h2>帯域減衰 [s]</h2>
                      <div className="table-scroll">
                        <table>
                          <thead>
                            <tr>
                              <th>Hz</th>
                              <th>EDT</th>
                              <th>T20</th>
                              <th>T30</th>
                              <th>R²</th>
                              <th>判定</th>
                            </tr>
                          </thead>
                          <tbody>
                            {result.decay.map((d) => (
                              <tr key={d.hz}>
                                <td>{d.hz}</td>
                                <td>{d.edt?.toFixed(3) ?? "—"}</td>
                                <td>{d.t20?.toFixed(3) ?? "—"}</td>
                                <td>{d.t30?.toFixed(3) ?? "—"}</td>
                                <td>{d.rSquared?.toFixed(3) ?? "—"}</td>
                                <td>{d.reason ?? "有効範囲内"}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </section>
                  )}
                  <details className="panel">
                    <summary>位相と再現情報</summary>
                    <ResponseChart
                      maxHz={chartMaxHz(result)}
                      curves={[{ name: "Phase", points: result.response }]}
                      phase
                    />
                    <p>
                      位相・遅延は時間基準と時計補正を検証した場合のみ比較可能。
                    </p>
                    <pre>{JSON.stringify(result.context, null, 2)}</pre>
                  </details>
                  <div className="actions">
                    <button
                      type="button"
                      onClick={() =>
                        download(
                          `${result.id}.csv`,
                          resultCSV(result),
                          "text/csv"
                        )
                      }
                    >
                      応答 CSV
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        download(
                          `${result.id}.json`,
                          JSON.stringify(result, null, 2),
                          "application/json"
                        )
                      }
                    >
                      全解析 JSON
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        download(
                          `${result.id}.html`,
                          reportHTML(result),
                          "text/html"
                        )
                      }
                    >
                      レポート HTML / 印刷PDF
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setContext(structuredClone(result.context));
                        setTab("測定");
                      }}
                    >
                      この条件で再測定
                    </button>
                  </div>
                </>
              ) : (
                <div className="panel empty">
                  <h2>まだ測定結果がありません</h2>
                  <button type="button" onClick={() => setTab("測定")}>
                    測定へ
                  </button>
                </div>
              )}
            </>
          )}
          {tab === "比較・履歴" && (
            <>
              <div className="section-heading">
                <div>
                  <h1>比較・履歴</h1>
                </div>
                <span className="badge">{results.length}件</span>
              </div>
              <section className="panel">
                <div className="fields">
                  <label>
                    変更前
                    <select
                      value={selected}
                      onChange={(e) => setSelected(e.target.value)}
                    >
                      <option value="">選択</option>
                      {results.map((r) => (
                        <option key={r.id} value={r.id}>
                          {r.title}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    変更後
                    <select
                      value={compareId}
                      onChange={(e) => setCompareId(e.target.value)}
                    >
                      <option value="">選択</option>
                      {results
                        .filter((r) => r.id !== selected)
                        .map((r) => (
                          <option key={r.id} value={r.id}>
                            {r.title}
                          </option>
                        ))}
                    </select>
                  </label>
                </div>
                {result && comparison ? (
                  <>
                    <ResponseChart
                      maxHz={chartMaxHz(result, comparison)}
                      curves={[
                        {
                          name: `Before · ${result.title}`,
                          points: smooth(result.response, fraction),
                        },
                        {
                          name: `After · ${comparison.title}`,
                          points: smooth(comparison.response, fraction),
                        },
                      ]}
                    />
                    {(() => {
                      const d = responseDistance(
                        result.response,
                        comparison.response
                      );
                      return d ? (
                        <p>
                          差のRMS <strong>{d.rms.toFixed(2)} dB</strong> ·
                          レベル差を除いた形状の差{" "}
                          <strong>{d.shapeRMS.toFixed(2)} dB</strong> ·
                          平均レベル差 {d.offset.toFixed(2)} dB
                        </p>
                      ) : (
                        <p>共通する周波数範囲が不足しています。</p>
                      );
                    })()}
                    {result.waterfall && comparison.waterfall && (
                      <Suspense fallback={<p>読み込み中…</p>}>
                        <div className="two-col">
                          {[
                            { title: "変更前", slices: result.waterfall },
                            { title: "変更後", slices: comparison.waterfall },
                          ].map((w, _, both) => (
                            <WaterfallView
                              key={w.title}
                              {...w}
                              top={Math.max(
                                ...both.map((b) => waterfallTop(b.slices))
                              )}
                            />
                          ))}
                        </div>
                      </Suspense>
                    )}
                    {comparisonWarnings(result, comparison).length > 0 && (
                      <div className="note">
                        条件に差があります。
                        <ul>
                          {comparisonWarnings(result, comparison).map((w) => (
                            <li key={w}>{w}</li>
                          ))}
                        </ul>
                      </div>
                    )}
                    <div className="fields">
                      <label>
                        仮説
                        <input
                          value={hypothesis}
                          onChange={(e) => setHypothesis(e.target.value)}
                          placeholder="例: 後壁から離すと80 Hzのピークが減る"
                        />
                      </label>
                      <label>
                        変更した内容
                        <input
                          value={change}
                          onChange={(e) => setChange(e.target.value)}
                          placeholder="一つの変更を具体的に"
                        />
                      </label>
                    </div>
                    <label>
                      聴感メモ
                      <textarea
                        value={notes}
                        onChange={(e) => setNotes(e.target.value)}
                        placeholder="試聴曲・音量・聞こえ方"
                      />
                    </label>
                    <button
                      type="button"
                      disabled={busy || !change}
                      onClick={() =>
                        task(async () => {
                          const e: Experiment = {
                            id: crypto.randomUUID(),
                            name: `${result.context.speakerId} / ${change}`,
                            beforeId: result.id,
                            afterId: comparison.id,
                            hypothesis,
                            change,
                            listeningNotes: notes,
                            createdAt: new Date().toISOString(),
                          };
                          await putLocal("experiments", e.id, e);
                          await refreshLocal();
                        })
                      }
                    >
                      比較と変更内容を保存
                    </button>
                  </>
                ) : (
                  <p className="empty">比較する測定を2つ選択</p>
                )}
              </section>
              {result && (
                <section className="panel">
                  <h2>似た応答パターン</h2>
                  {results
                    .filter(
                      (r) => r.id !== result.id && r.quality.level !== "invalid"
                    )
                    .map((r) => ({
                      r,
                      d: responseDistance(result.response, r.response),
                    }))
                    .filter((x) => x.d)
                    .sort((a, b) => a.d!.shapeRMS - b.d!.shapeRMS)
                    .slice(0, 5)
                    .map(({ r, d }) => (
                      <button
                        type="button"
                        className="pattern-row"
                        key={r.id}
                        onClick={() => setCompareId(r.id)}
                      >
                        <span>
                          {r.title} · {r.context.speakerId}
                        </span>
                        <strong>{d!.shapeRMS.toFixed(2)} dB</strong>
                      </button>
                    ))}
                </section>
              )}
              <section className="panel">
                <h2>測定履歴</h2>
                <label>
                  履歴を検索
                  <input
                    type="search"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder="ファイル名・スピーカー・用途"
                  />
                </label>
                <div className="table-scroll">
                  <table>
                    <thead>
                      <tr>
                        <th>測定</th>
                        <th>日時</th>
                        <th>経路</th>
                        <th>品質</th>
                      </tr>
                    </thead>
                    <tbody>
                      {results
                        .filter((r) =>
                          `${r.title} ${r.context.speakerId} ${r.context.profile.purpose}`
                            .toLowerCase()
                            .includes(search.toLowerCase())
                        )
                        .map((r) => (
                          <tr key={r.id}>
                            <td>
                              <button
                                type="button"
                                className="text-button"
                                onClick={() => {
                                  setSelected(r.id);
                                  setTab("解析");
                                }}
                              >
                                {r.title}
                              </button>
                            </td>
                            <td>{new Date(r.createdAt).toLocaleString()}</td>
                            <td>
                              {r.context.speakerId} / {r.context.profile.route}
                            </td>
                            <td>{qualityName[r.quality.level]}</td>
                          </tr>
                        ))}
                    </tbody>
                  </table>
                </div>
                {results.length === 0 && <p className="empty">測定なし</p>}
              </section>
              <ObservationsPanel observations={observations} />
              <section className="panel">
                <h2>原音と保存状況</h2>
                <output className="status" aria-live="polite">
                  {status}
                </output>
                {busy && abort.current && (
                  <button type="button" onClick={() => abort.current?.abort()}>
                    解析を中止
                  </button>
                )}
                {captures.length === 0 && <p className="muted">原音なし</p>}
                {captures.map((c) => (
                  <div className="capture-row" key={c.id}>
                    <div>
                      <strong>
                        {c.context.speakerId} ·{" "}
                        {(c.frames / c.sampleRate).toFixed(1)} s
                      </strong>
                      <p className="muted">
                        {new Date(c.createdAt).toLocaleString()} ·{" "}
                        {c.sampleRate} Hz · {c.status}
                        {c.reason ? ` · ${c.reason}` : ""}
                      </p>
                    </div>
                    <div className="actions">
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() =>
                          task(async () =>
                            download(`${c.id}.wav`, await captureWav(c))
                          )
                        }
                      >
                        WAV
                      </button>
                      {c.purpose === "sweep" &&
                        (c.status === "complete" ||
                          c.status === "uploaded") && (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() =>
                              task(async () => {
                                const controller = new AbortController();
                                abort.current = controller;
                                setRecording(true);
                                try {
                                  const { analyzeLocalCapture } = await import(
                                    "./localAnalysis"
                                  );
                                  const r = await analyzeLocalCapture(
                                    c,
                                    controller.signal,
                                    setStatus
                                  );
                                  await saveResult(r);
                                } finally {
                                  abort.current = null;
                                  setRecording(false);
                                }
                              })
                            }
                          >
                            原音から再解析
                          </button>
                        )}
                    </div>
                  </div>
                ))}
              </section>
              <section className="panel">
                <h2>改善ログ</h2>
                {experiments.map((e) => (
                  <details key={e.id}>
                    <summary>{e.name}</summary>
                    <p>仮説: {e.hypothesis}</p>
                    <p>変更: {e.change}</p>
                    <p>聴感: {e.listeningNotes}</p>
                    <button
                      type="button"
                      onClick={() => {
                        setSelected(e.beforeId);
                        setCompareId(e.afterId);
                      }}
                    >
                      比較を開く
                    </button>
                  </details>
                ))}
              </section>
              <section className="panel">
                <h2>バックアップ</h2>
                <p className="muted">データはこの端末にのみ保存されます。</p>
                <div className="actions">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => task(exportBackup)}
                  >
                    端末データをZIPに保存
                  </button>
                  <label className="file-button">
                    ZIPから復元
                    <input
                      type="file"
                      accept=".zip"
                      disabled={busy}
                      onChange={(e) => {
                        const f = e.target.files?.[0];
                        if (f)
                          task(async () => {
                            await restoreBackup(f);
                            await refreshLocal();
                          });
                      }}
                    />
                  </label>
                </div>
              </section>
            </>
          )}
          {tab === "部屋・機材" && (
            <RoomPanel context={context} change={setContext} task={task} />
          )}
          {tab === "AVR" && (
            <Suspense fallback={<p>AVRを読み込み中…</p>}>
              <AvrPanel context={context} onChange={setContext} />
            </Suspense>
          )}
          {tab === "接続" && (
            <>
              <DevicesPanel endpoints={endpoints} />
              <StimulusPanel context={context} task={task} />
            </>
          )}
        </main>
      </div>
    </div>
  );
}
