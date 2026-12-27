import { useEffect, useRef, useState } from "react";
import { doubtful } from "./AnalysisPanel";
import { decibels, frequencyScale, LineChart, readHertz } from "./Charts";
import { InputSession, Recorder } from "./capture";
import { speakerName } from "./defaults";
import { inputOf, type Lab, playerOf, useStopOnLeave } from "./lab";
import {
  LiveAnalyzer,
  type Loudness,
  ncText,
  noiseRating,
  type Weighting,
  weightings,
} from "./live";
import { getLocal, putLocal, saveResult } from "./local";
import {
  analyzeLocalAmbientCapture,
  readCaptureSamples,
} from "./localAnalysis";
import { DeviceRows, playNoise, withInput } from "./MeasurePanel";
import { pause } from "./measurement";
import { hasNative } from "./native";
import { type Playback, unreachable } from "./playback";
import type { AmbientObservation } from "./types";
import {
  ActionRow,
  Choice,
  Fact,
  fixed,
  Group,
  NumberRow,
  Segments,
  Signal,
  Toggle,
  useSignal,
} from "./ui";

interface View {
  /** The bands are this part of an octave wide. */
  fraction: number;
  bands: { hz: number; db: number }[];
  held: number[];
  loudness: Record<Weighting, Loudness>;
  octaves: number[];
}
const speeds = [
  [0.2, "速い"],
  [1, "標準"],
  [4, "ゆっくり"],
  [Number.POSITIVE_INFINITY, "平均し続ける"],
] as const;
const widths = [
  [1, "1 oct"],
  [3, "1/3 oct"],
  [6, "1/6 oct"],
  [12, "1/12 oct"],
  [24, "1/24 oct"],
] as const;
const RECORD_SECONDS = 30;

/** Spectrum and level of what the microphone hears right now. */
export function LivePanel({ lab }: { lab: Lab }) {
  const [view] = useState(() => new Signal<View | null>(null)),
    [fraction, setFraction] = useState(3),
    [time, setTime] = useState(1),
    [hold, setHold] = useState(false),
    [source, setSource] = useState(""),
    [curve, setCurve] = useState<Weighting>("A"),
    [kept, setKept] = useState(""),
    /** From full scale to sound pressure level. Null until matched to a level meter. */
    [offset, setOffset] = useState<number | null>(null);
  const player = playerOf(lab),
    { input, channel } = inputOf(lab),
    running = lab.job === "ライブ";
  const analyzer = useRef<LiveAnalyzer>(null),
    held = useRef<number[]>([]),
    options = useRef({ fraction, hold });
  options.current = { fraction, hold };
  const key = `spl:${input?.id ?? ""}:${channel}`;
  useEffect(() => {
    void getLocal<number>("settings", key).then((n) => setOffset(n ?? null));
  }, [key]);
  useStopOnLeave(lab, "ライブ");
  const reset = () => {
    analyzer.current?.reset();
    held.current = [];
  };

  const listen = () =>
    lab.start("ライブ", async (signal) => {
      setKept("");
      let fault: string | undefined, playback: Playback | undefined;
      const session = new InputSession(
        (samples) => {
          const live = analyzer.current;
          if (!live) return;
          live.push(samples);
          const { fraction, hold } = options.current,
            bands = live.bands(fraction);
          if (!hold || held.current.length !== bands.length)
            held.current = bands.map((b) => b.db);
          else
            held.current = bands.map((b, i) => Math.max(b.db, held.current[i]));
          view.set({
            fraction,
            bands,
            held: held.current,
            loudness: {
              A: live.loudness("A"),
              C: live.loudness("C"),
              Z: live.loudness("Z"),
            },
            octaves: live.octaves(),
          });
        },
        (reason) => {
          fault = reason;
        }
      );
      try {
        const { sampleRate } = await session.start(input?.id ?? "", channel);
        const live = new LiveAnalyzer(sampleRate);
        live.time = time;
        analyzer.current = live;
        if (source && player) {
          playback = await playNoise(player.id, source, lab.context, signal);
          await pause(2000, signal);
          // The noise repeats with the length of the spectrum at this rate.
          live.periodic = sampleRate === lab.context.profile.sampleRate;
          reset();
        }
        for (;;) {
          await pause(500, signal);
          const problem = fault ?? playback?.failure;
          if (problem) throw new Error(problem);
        }
      } finally {
        await playback?.stop();
        await session.stop();
        analyzer.current = null;
      }
    });

  const keepAverage = () =>
    lab.attempt(async () => {
      const bands = analyzer.current?.bands(24) ?? [];
      if (!bands.length) return;
      const id = crypto.randomUUID();
      await saveResult({
        schemaVersion: 1,
        id,
        sessionId: crypto.randomUUID(),
        createdAt: new Date().toISOString(),
        version: "live/1.0.0",
        source: "noise-average",
        title: source
          ? `${speakerName(source)}のピンクノイズ`
          : "マイクの平均スペクトル",
        context: {
          ...withInput(structuredClone(lab.context), input),
          speakerId: source || lab.context.speakerId,
          player: source ? player?.name : undefined,
        },
        response: bands,
        quality: {
          level: "relative",
          reasons: ["1/24オクターブごとに平均した音の大きさです"],
          snrDB: null,
          clippedSamples: 0,
          driftPPM: null,
        },
        delaySeconds: null,
        rawArtifactId: null,
      });
      await lab.reload();
      setKept(id);
    });

  return (
    <>
      <Readout view={view} curve={curve} setCurve={setCurve} offset={offset} />
      <Group>
        <Spectrum
          view={view}
          hold={hold}
          shade={doubtful(
            { context: withInput(lab.context, input) },
            20,
            20000
          )}
          offset={offset ?? 0}
        />
        {running ? (
          <>
            <ActionRow onClick={reset}>最初から測り直す</ActionRow>
            <ActionRow onClick={keepAverage}>このスペクトルを保存</ActionRow>
            <ActionRow destructive onClick={lab.stop}>
              停止
            </ActionRow>
          </>
        ) : (
          <ActionRow
            disabled={!hasNative() || !input || lab.job !== null}
            onClick={listen}
          >
            {source ? "鳴らして測る" : "マイクで聞く"}
          </ActionRow>
        )}
        {kept && (
          <ActionRow
            onClick={() => {
              lab.select(kept);
              lab.open("解析");
            }}
          >
            保存したスペクトルを見る
          </ActionRow>
        )}
      </Group>
      <Group title="表示">
        <Choice
          label="帯域の幅"
          value={fraction}
          options={widths}
          onChange={setFraction}
        />
        <Choice
          label="動き"
          value={time}
          options={speeds}
          onChange={(next) => {
            setTime(next);
            if (analyzer.current) analyzer.current.time = next;
            if (next === Number.POSITIVE_INFINITY) reset();
          }}
        />
        <Toggle label="最大値を残す" checked={hold} onChange={setHold} />
      </Group>
      <Group title="音源">
        <Choice
          label="ピンクノイズ"
          value={source}
          disabled={lab.job !== null || !player}
          options={[
            ["", "鳴らさない"],
            ...lab.context.room.speakers
              .filter((s) => !unreachable.includes(s.id))
              .map((s) => [s.id, `${speakerName(s.id)} · ${s.label}`] as const),
          ]}
          onChange={setSource}
        />
        {hasNative() && <DeviceRows lab={lab} />}
      </Group>
      <Meter
        view={view}
        running={running}
        offset={offset}
        onOffset={(next) =>
          lab.attempt(async () => {
            await putLocal("settings", key, next);
            setOffset(next);
          })
        }
      />
      <AmbientRecorder lab={lab} offset={offset} />
    </>
  );
}

function Readout({
  view,
  curve,
  setCurve,
  offset,
}: {
  view: Signal<View | null>;
  curve: Weighting;
  setCurve(curve: Weighting): void;
  offset: number | null;
}) {
  const levels = useSignal(view)?.loudness[curve],
    text = (db: number | undefined) =>
      db === undefined ? "—" : fixed(db + (offset ?? 0), 1);
  return (
    <section className="readout" aria-label="音の大きさ">
      <p>
        <b className={levels ? undefined : "quiet"}>{text(levels?.slow)}</b>
        <span>
          {offset === null ? "dBFS" : "dB"}
          {curve !== "Z" && `(${curve})`}
        </span>
      </p>
      <dl>
        <div>
          <dt>速い</dt>
          <dd>{text(levels?.fast)}</dd>
        </div>
        <div>
          <dt>平均</dt>
          <dd>{text(levels?.mean)}</dd>
        </div>
        <div>
          <dt>最大</dt>
          <dd>{text(levels?.max)}</dd>
        </div>
      </dl>
      <Segments
        label="周波数の重み"
        options={weightings}
        value={curve}
        onChange={setCurve}
      />
    </section>
  );
}

function Spectrum({
  view,
  hold,
  shade,
  offset,
}: {
  view: Signal<View | null>;
  hold: boolean;
  shade: [number, number][];
  offset: number;
}) {
  const { fraction, bands, held } = useSignal(view) ?? {
    fraction: 1,
    bands: [],
    held: [],
  };
  const [top, setTop] = useState(-20);
  const loudest = Math.max(-120, ...held, ...bands.map((b) => b.db)) + offset;
  // The scale moves only when the sound leaves it, so that the bars stay readable.
  const wanted = Math.ceil((loudest + 3) / 10) * 10;
  if (bands.length && (loudest > top || wanted < top - 20)) setTop(wanted);
  return (
    <LineChart
      label="スペクトル"
      units="縦 dB · 横 Hz"
      curves={[
        ...(hold && held.length === bands.length
          ? [
              {
                name: "最大値",
                quiet: "solid" as const,
                points: bands.map((b, i) => [b.hz, held[i] + offset] as const),
              },
            ]
          : []),
        {
          name: "いま",
          bars: fraction,
          points: bands.map((b) => [b.hz, b.db + offset] as const),
        },
      ]}
      x={frequencyScale(18, 22000)}
      y={{
        min: top - 70,
        max: top,
        ticks: Array.from({ length: 8 }, (_, i) => top - 70 + i * 10),
      }}
      shade={shade}
      read={decibels}
      readX={readHertz}
    />
  );
}

/** Turns levels relative to full scale into sound pressure levels, by comparing once with a level meter. */
function Meter({
  view,
  running,
  offset,
  onOffset,
}: {
  view: Signal<View | null>;
  running: boolean;
  offset: number | null;
  onOffset(offset: number | null): void;
}) {
  const [reading, setReading] = useState(75);
  const octaves = useSignal(view)?.octaves,
    rating =
      offset !== null && octaves?.length === 8 && octaves[4] > -150
        ? noiseRating(octaves.map((db) => db + offset))
        : undefined;
  return (
    <Group
      title="音圧レベル"
      note={
        offset === null
          ? "一定の音を鳴らし、マイクの隣に置いた騒音計の値（dB(A)、SLOW）を入れると、画面の値が音圧レベルになります。"
          : "マイクや入力ゲインを変えたら、合わせ直してください。"
      }
    >
      {rating && (
        <Fact label="ここまでの平均のNC値・NR値">
          {ncText(rating.nc)} · NR {fixed(rating.nr)}
        </Fact>
      )}
      <NumberRow
        label="騒音計の値"
        unit="dB(A)"
        min={20}
        max={130}
        value={reading}
        onChange={setReading}
      />
      <ActionRow
        disabled={!running}
        onClick={() => {
          const now = view.value?.loudness.A.slow;
          if (now !== undefined) onOffset(reading - now);
        }}
      >
        この値に合わせる
      </ActionRow>
      {offset !== null && (
        <ActionRow destructive onClick={() => onOffset(null)}>
          合わせた値を消す
        </ActionRow>
      )}
    </Group>
  );
}

/** Outside the screen, because the recording goes on when that is left. */
const secondsLeft = new Signal(RECORD_SECONDS);

/** Keeps the background noise of the room for later comparison. */
function AmbientRecorder({ lab, offset }: { lab: Lab; offset: number | null }) {
  const left = useSignal(secondsLeft),
    [saved, setSaved] = useState(false);
  const { input, channel } = inputOf(lab),
    running = lab.job === "録音";
  const record = () =>
    lab.start("録音", async (signal) => {
      setSaved(false);
      let fault: string | undefined;
      const recorder = new Recorder(
        () => {},
        (reason) => {
          fault = reason;
        }
      );
      await recorder.start(withInput(lab.context, input), input?.id ?? "", {
        channel,
        purpose: "ambient",
      });
      try {
        for (let s = RECORD_SECONDS; s > 0 && !fault; s--) {
          secondsLeft.set(s);
          await pause(1000, signal);
        }
      } catch (error) {
        await recorder.stop("停止しました");
        throw error;
      }
      const capture = await recorder.stop();
      if (capture?.status !== "complete")
        throw new Error(capture?.reason ?? "録音が完了しませんでした");
      const values = await analyzeLocalAmbientCapture(capture, signal);
      const observation: AmbientObservation = {
        ...values,
        schemaVersion: 1,
        id: crypto.randomUUID(),
        createdAt: capture.createdAt,
        context: capture.context,
        localCaptureId: capture.id,
        durationSeconds: capture.frames / capture.sampleRate,
        sampleRate: capture.sampleRate,
        spectrumUnit: "dBFS/Hz",
        reasons: [],
      };
      if (offset !== null) {
        const live = new LiveAnalyzer(capture.sampleRate);
        live.push(await readCaptureSamples(capture, signal));
        observation.loudness = {
          a: live.loudness("A").mean + offset,
          ...noiseRating(live.octaves().map((db) => db + offset)),
        };
      }
      await putLocal("observations", observation.id, observation);
      await lab.reload();
      setSaved(true);
    });
  return (
    <Group
      title="部屋の静かさ"
      note="空調や冷蔵庫などの音を録音して、あとで比べられるように残します。"
    >
      {running ? (
        <>
          <output className="row">あと{left}秒</output>
          <ActionRow destructive onClick={lab.stop}>
            停止
          </ActionRow>
        </>
      ) : (
        <ActionRow
          disabled={!hasNative() || !input || lab.job !== null}
          onClick={record}
        >
          {RECORD_SECONDS}秒録音する
        </ActionRow>
      )}
      {saved && (
        <ActionRow onClick={() => lab.open("履歴")}>
          録音した環境音を見る
        </ActionRow>
      )}
    </Group>
  );
}
