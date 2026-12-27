import { useMemo, useState } from "react";
import {
  averageResponse,
  bandLevel,
  bandOf,
  eqSuggestions,
  fittedTarget,
  levelBand,
  losesBass,
  roomModes,
  smooth,
} from "./analysis";
import { decibels, ResponseChart } from "./Charts";
import { DecaySection } from "./DecaySection";
import { gatedResponse } from "./dsp";
import { InfoSection } from "./InfoSection";
import {
  describe,
  formatTime,
  groupResults,
  type Lab,
  nameOf,
  placeName,
  useDetails,
} from "./lab";
import { isSM58 } from "./microphones";
import { TimeSection } from "./TimeSection";
import type { AnalysisResult, ResponsePoint } from "./types";
import { Choice, Group, Segments, Toggle } from "./ui";

const sections = ["周波数", "時間", "減衰", "情報"] as const;

/** Where a vocal microphone is no longer within its specification. */
export const doubtful = (
  { context }: Pick<AnalysisResult, "context">,
  minHz: number,
  maxHz: number
): [number, number][] =>
  isSM58(context)
    ? (
        [
          [minHz, 50],
          [15000, maxHz],
        ] as [number, number][]
      ).filter(([from, to]) => from < to)
    : [];

/** Every result, grouped by the run it belongs to. */
export function ResultPicker({
  lab,
  label,
  value,
  exclude,
  none,
  onChange,
}: {
  lab: Lab;
  label: string;
  value: string;
  exclude?: string;
  /** What to call an empty choice. */
  none?: string;
  onChange(id: string): void;
}) {
  const chosen = lab.results.find((r) => r.id === value);
  return (
    <div className="row">
      <span>
        {label}
        {chosen && (
          <small>
            {formatTime(chosen.createdAt)}
            {chosen.source === "sweep" && ` · ${placeName(chosen)}`}
          </small>
        )}
      </span>
      <select
        aria-label={label}
        value={value}
        onChange={(e) => onChange(e.target.value)}
      >
        {none !== undefined && <option value="">{none}</option>}
        {groupResults(lab.results).map((g) => (
          <optgroup key={g.key} label={g.title}>
            {g.results
              .filter((r) => r.id !== exclude)
              .map((r) => (
                <option key={r.id} value={r.id}>
                  {nameOf(r)}
                </option>
              ))}
          </optgroup>
        ))}
      </select>
    </div>
  );
}

export function AnalysisPanel({ lab }: { lab: Lab }) {
  const [section, setSection] = useState<(typeof sections)[number]>("周波数");
  const summary = lab.results.find((r) => r.id === lab.selected),
    result = useDetails(summary);
  if (!summary)
    return (
      <div className="empty">
        <h2>測定がありません</h2>
        <button type="button" onClick={() => lab.open("測定")}>
          測定を始める
        </button>
      </div>
    );
  return (
    <>
      <Group>
        <ResultPicker
          lab={lab}
          label="測定"
          value={summary.id}
          onChange={lab.select}
        />
      </Group>
      {summary.quality.level === "invalid" && (
        <p className="note problem">
          この測定は使えません。{summary.quality.reasons.join("。")}。
        </p>
      )}
      <Segments
        label="解析の種類"
        options={sections}
        value={section}
        onChange={setSection}
      />
      {result && section === "周波数" && (
        <FrequencySection lab={lab} result={result} />
      )}
      {result && section === "時間" && <TimeSection result={result} />}
      {result && section === "減衰" && <DecaySection result={result} />}
      {result && section === "情報" && (
        <InfoSection key={result.id} lab={lab} result={result} />
      )}
    </>
  );
}

const smoothings = [
  [0, "なし"],
  [48, "1/48 oct"],
  [24, "1/24 oct"],
  [12, "1/12 oct"],
  [6, "1/6 oct"],
  [3, "1/3 oct"],
] as const;
const ranges = [
  [0, "全体"],
  [300, "低域と固有振動"],
] as const;
const windows = [
  [0, "部屋の響きを含む"],
  [50, "50 ms"],
  [20, "20 ms"],
  [10, "10 ms"],
  [5, "5 ms（直接音）"],
] as const;

function FrequencySection({
  lab,
  result,
}: {
  lab: Lab;
  result: AnalysisResult;
}) {
  const fraction = lab.setup.smoothing,
    [gated, setGate] = useState(0),
    [low, setLow] = useState(0),
    [added, setAdded] = useState<string[]>([]),
    [level, setLevel] = useState(false),
    [mean, setMean] = useState(false);
  const { context, early } = result,
    target = useMemo(() => fittedTarget(result), [result]),
    others = added.filter(
      (id) => id !== result.id && lab.results.some((r) => r.id === id)
    );
  // In the order in which they were measured.
  const siblings = lab.results
    .filter(
      (r) =>
        r.id !== result.id &&
        context.run &&
        r.context.run?.id === context.run.id
    )
    .reverse();
  const shown = useMemo(
    () => [
      result,
      ...added.flatMap(
        (id) => lab.results.find((r) => r.id === id && id !== result.id) ?? []
      ),
    ],
    [result, added, lab.results]
  );
  // Beside curves that hold the whole sound, one of the direct sound alone would mislead.
  const gate = shown.length > 1 ? 0 : gated;
  // A subwoofer has no mid range to compare by.
  const full = shown.every((r) => (r.response.at(-1)?.hz ?? 0) > 2000);
  const band = bandOf(...shown),
    { minHz } = band,
    maxHz = low || band.maxHz;
  const curves = useMemo(() => {
    const together = shown.every(
      (r) => r === result || r.context.run?.id === result.context.run?.id
    );
    const drawn = shown.map((r) => {
      const raw =
        gate && early
          ? gatedResponse(
              early,
              gate,
              r.response.at(-1)?.hz ?? 20000,
              context.calibration?.points
            )
          : r.response;
      const points = smooth(raw, fraction),
        offset = level
          ? ((full
              ? bandLevel(points, 500, 2000)
              : bandLevel(points, 30, 80)) ?? 0)
          : 0;
      return {
        name: together ? nameOf(r) : describe(r),
        points: points.map((p) => ({ hz: p.hz, db: p.db - offset })),
      };
    });
    return drawn;
  }, [shown, result, early, gate, fraction, level, full, context.calibration]);
  const average =
    mean && curves.length > 1
      ? averageResponse(curves.map((c) => c.points))
      : undefined;
  const toggle = (id: string) =>
    setAdded(
      others.includes(id)
        ? others.filter((x) => x !== id)
        : // Four colours can still be told apart.
          [...others, id].slice(-3)
    );
  const cuts = eqSuggestions(result);
  return (
    <>
      <Group>
        <ResponseChart
          minHz={minHz}
          maxHz={maxHz}
          curves={[
            ...(result.noiseFloor && shown.length === 1 && !gate
              ? [
                  {
                    name: "周囲の雑音",
                    points: result.noiseFloor,
                    quiet: "solid" as const,
                  },
                ]
              : []),
            ...(target.length && !level
              ? [
                  {
                    name: "目標",
                    points: target,
                    quiet: "dashed" as const,
                  },
                ]
              : []),
            ...curves,
            ...(average
              ? [{ name: "平均", points: average, quiet: "solid" as const }]
              : []),
          ]}
          shade={doubtful(result, minHz, maxHz)}
          markers={
            low
              ? roomModes(context.room).map((m) => ({
                  x: m.hz,
                  label: m.indices,
                  strong: m.kind === "軸",
                }))
              : []
          }
        />
        {siblings.length > 0 && (
          <div className="row chips">
            {siblings.map((r) => (
              <button
                type="button"
                key={r.id}
                aria-pressed={others.includes(r.id)}
                onClick={() => toggle(r.id)}
              >
                {nameOf(r)}
              </button>
            ))}
          </div>
        )}
        <ResultPicker
          lab={lab}
          label="重ねる"
          value=""
          exclude={result.id}
          none="測定を選ぶ"
          onChange={(id) => id && toggle(id)}
        />
        {others.length > 0 && (
          <>
            <Toggle
              label={`${full ? "500 Hz〜2 kHz" : "30〜80 Hz"}で高さをそろえる`}
              checked={level}
              onChange={setLevel}
            />
            <Toggle label="平均" checked={mean} onChange={setMean} />
          </>
        )}
        <Choice label="範囲" value={low} options={ranges} onChange={setLow} />
        <Choice
          label="平滑化"
          value={fraction}
          options={smoothings}
          onChange={(smoothing) => lab.change({ smoothing })}
        />
        {early && shown.length === 1 && (
          <Choice
            label="時間の窓"
            value={gate}
            options={windows}
            onChange={setGate}
          />
        )}
      </Group>
      {(low > 0 || isSM58(context)) && (
        <p className="note">
          {low > 0 &&
            "縦の線は、部屋の寸法から求めた固有振動。濃い線は向かい合う2面の間のものです。"}
          {isSM58(context) &&
            "網かけはSM58の仕様（50 Hz〜15 kHz）の範囲外です。"}
          {losesBass(result) &&
            "SM58は低音を小さく録る（50 Hzで約8 dB）ので、SWの山とPEQの値は出しません。iPhoneのマイクで測るか、校正ファイルを読み込むと出ます。"}
        </p>
      )}
      {cuts.length > 0 && (
        <Group
          title="低域の山"
          note={
            target.length
              ? "目標カーブより3 dB以上高いところと、それを打ち消すPEQの値です。"
              : `${levelBand(result)?.[0] === 30 ? "30〜80 Hz" : "200 Hz〜2 kHz"}の平均より3 dB以上高いところと、それを打ち消すPEQの値です。`
          }
        >
          <table>
            <thead>
              <tr>
                <th>周波数</th>
                <th>ゲイン</th>
                <th>Q</th>
              </tr>
            </thead>
            <tbody>
              {cuts.map((p) => (
                <tr key={p.hz}>
                  <td>{p.hz.toFixed(1)} Hz</td>
                  <td>{decibels(p.gainDB)}</td>
                  <td>{p.q.toFixed(1)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Group>
      )}
      <DistortionChart result={result} />
    </>
  );
}

const percent = (db: number) => `${(100 * 10 ** (db / 20)).toPrecision(2)} %`;

/** Harmonics of the loudspeaker, as far as they rise above the background noise. */
function DistortionChart({ result }: { result: AnalysisResult }) {
  const { distortion } = result;
  if (!distortion?.length) return null;
  const curve = (
    name: string,
    of: (p: NonNullable<AnalysisResult["distortion"]>[number]) => number
  ) => ({
    name,
    // A harmonic beyond the end of the sweep has no level.
    points: distortion.map(
      (p): ResponsePoint => ({
        hz: p.hz,
        db: of(p) > -150 ? of(p) : Number.NaN,
      })
    ),
  });
  const { minHz, maxHz } = bandOf(result);
  return (
    <Group
      title="歪み"
      note="鳴らした音を0 dBとした高調波の大きさ。灰色の線より下は雑音に埋もれています。"
    >
      <ResponseChart
        label="高調波歪み"
        minHz={minHz}
        maxHz={maxHz > 500 ? 10000 : 250}
        span={80}
        curves={[
          { ...curve("雑音", (p) => p.floor), quiet: "solid" },
          { ...curve("全体", (p) => p.thd), wide: true },
          curve("2次", (p) => p.second),
          curve("3次", (p) => p.third),
        ]}
        read={(db) => `${decibels(db)}（${percent(db)}）`}
      />
    </Group>
  );
}
