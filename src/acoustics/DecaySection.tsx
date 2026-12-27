import { lazy, Suspense, useMemo, useState } from "react";
import { interpolate, roomModes } from "./analysis";
import { decibels, frequencyScale, LineChart, readHertz } from "./Charts";
import type { AnalysisResult, DecayMetric } from "./types";
import { Choice, Group, NumberRow } from "./ui";

const WaterfallView = lazy(() => import("./WaterfallView"));

export function DecaySection({ result }: { result: AnalysisResult }) {
  if (!result.decay?.length && !result.waterfall)
    return <p className="note">この測定には、減衰の情報がありません。</p>;
  return (
    <>
      <ReverberationTime result={result} />
      {result.waterfall && (
        <Group title="低域の減衰">
          <Suspense fallback={<div className="stage" />}>
            <WaterfallView slices={result.waterfall} />
          </Suspense>
        </Group>
      )}
      <SingleFrequency result={result} />
    </>
  );
}

function ReverberationTime({ result: { decay } }: { result: AnalysisResult }) {
  if (!decay?.length) return null;
  const seconds = (x: number | null) => (x === null ? "—" : x.toFixed(2)),
    curve = (name: string, of: (d: DecayMetric) => number | null) => ({
      name,
      points: decay.map((d) => [d.hz, of(d) ?? Number.NaN] as const),
    });
  const curves = [
    curve("響き", (d) => d.t30 ?? d.t20),
    curve("初期の減衰", (d) => d.edt),
  ].filter((c) => c.points.some(([, s]) => s > 0));
  const longest = Math.max(
      0.3,
      ...curves.flatMap((c) => c.points.map((p) => p[1] || 0))
    ),
    step = longest > 1.2 ? 0.5 : longest > 0.6 ? 0.2 : 0.1,
    top = Math.ceil((longest * 1.05) / step) * step;
  return (
    <Group
      title="残響時間"
      note={
        <>
          60 dB小さくなるまでの秒数に換算した値。250
          Hzより下は部屋の固有振動の減衰で、残響時間とは呼べません。
          {decay.some(
            (d) => d.edt === null || d.t20 === null || d.t30 === null
          ) &&
            "「—」は、雑音に埋もれたか、減り方が一定でなくて求められなかった値です。"}
        </>
      }
    >
      <LineChart
        label="帯域ごとの残響時間"
        units="縦 秒 · 横 Hz"
        curves={curves}
        x={{
          ...frequencyScale(
            decay[0].hz / 1.26,
            decay[decay.length - 1].hz * 1.26
          ),
          ticks: decay.map((d) => d.hz),
        }}
        y={{
          min: 0,
          max: top,
          ticks: Array.from(
            { length: Math.round(top / step) + 1 },
            (_, i) => i * step
          ),
          format: (v) => v.toFixed(1),
        }}
        read={(s) => `${s.toFixed(2)} 秒`}
        readX={readHertz}
        height={200}
      />
      <table>
        <thead>
          <tr>
            <th>帯域</th>
            <th>EDT</th>
            <th>T20</th>
            <th>T30</th>
          </tr>
        </thead>
        <tbody>
          {decay.map((d) => (
            <tr key={d.hz}>
              <td>{d.hz >= 1000 ? `${d.hz / 1000} kHz` : `${d.hz} Hz`}</td>
              <td>{seconds(d.edt)}</td>
              <td>{seconds(d.t20)}</td>
              <td>{seconds(d.t30)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </Group>
  );
}

/** How long one frequency rings, such as that of a room mode. */
function SingleFrequency({ result }: { result: AnalysisResult }) {
  const { waterfall } = result,
    { room } = result.context;
  const modes = useMemo(() => roomModes(room), [room]);
  const [hz, setHz] = useState(() => Math.round(modes[0]?.hz ?? 40));
  const start = waterfall?.[0] && interpolate(waterfall[0].response, hz);
  if (!waterfall || typeof start !== "number") return null;
  const near = modes.find((m) => Math.abs(m.hz - hz) < 0.51);
  return (
    <Group
      title="1つの周波数の減衰"
      note="測り分けられる幅は約2 Hz。最初の0.1秒は、計算に使う窓の立ち上がりを含みます。"
    >
      <LineChart
        label={`${hz} Hzの減衰`}
        units="縦 dB · 横 ms"
        curves={[
          {
            name: `${hz} Hz`,
            points: waterfall.map((s) => [
              s.seconds * 1000,
              (interpolate(s.response, hz) ?? Number.NaN) - start,
            ]),
          },
        ]}
        x={{ min: 0, max: 500, ticks: [0, 100, 200, 300, 400, 500] }}
        y={{
          min: -60,
          max: 5,
          ticks: [-60, -40, -20, 0],
        }}
        read={decibels}
        readX={(ms) => `${ms.toFixed(0)} ms`}
        height={200}
      />
      <Choice
        label="固有振動"
        value={near?.indices ?? ""}
        options={[
          ["", "選ぶ"],
          ...modes.map(
            (m) =>
              [
                m.indices,
                `${m.hz.toFixed(1)} Hz · ${m.kind} (${m.indices})`,
              ] as const
          ),
        ]}
        onChange={(indices) => {
          const mode = modes.find((m) => m.indices === indices);
          if (mode) setHz(Number(mode.hz.toFixed(1)));
        }}
      />
      <NumberRow
        label="周波数"
        unit="Hz"
        min={20}
        max={300}
        value={hz}
        onChange={setHz}
      />
    </Group>
  );
}
