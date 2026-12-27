import { useMemo, useState } from "react";
import { firstReflections } from "./analysis";
import {
  decibels,
  frequencyScale,
  LineChart,
  readHertz,
  SpectrogramChart,
} from "./Charts";
import { speakerName } from "./defaults";
import { reflections } from "./metrics";
import type { AnalysisResult } from "./types";
import { Fact, fixed, Group, Segments, useLight } from "./ui";

const milliseconds = (s: number, digits = 1) => `${fixed(s * 1000, digits)} ms`;

export function TimeSection({ result }: { result: AnalysisResult }) {
  const { delaySeconds, polarity, context, early, response } = result,
    louder = useLight() ? "濃い" : "明るい";
  if (!early && !response.some((p) => p.phase !== undefined))
    return <p className="note">この測定には、時間の情報がありません。</p>;
  return (
    <>
      {(delaySeconds !== null || polarity) && (
        <Group>
          {delaySeconds !== null &&
            context.referenceSpeaker &&
            context.referenceSpeaker !== context.speakerId && (
              <Fact
                label={`${speakerName(context.referenceSpeaker)}との到達差`}
              >
                {delaySeconds > 0 ? "+" : ""}
                {milliseconds(delaySeconds, 2)}
              </Fact>
            )}
          {polarity && <Fact label="極性">{polarity > 0 ? "正" : "負"}</Fact>}
        </Group>
      )}
      <EarlySound result={result} />
      {result.spectrogram && (
        <Group title="スペクトログラム">
          <SpectrogramChart
            data={result.spectrogram}
            note={`横軸は直接音からの時間 [ms]。${louder}ほど大きい音です。`}
          />
        </Group>
      )}
      <DelayChart result={result} />
      <Clarity result={result} />
    </>
  );
}

const views = ["反射", "インパルス", "ステップ"] as const;

/** The first 80 ms: what the walls send back, and how the drivers start. */
function EarlySound({ result }: { result: AnalysisResult }) {
  const [view, setView] = useState<(typeof views)[number]>("反射");
  const { early, context, source } = result;
  const found = useMemo(() => {
    if (!early) return [];
    const speaker = context.room.speakers.find(
      (s) => s.id === context.speakerId
    );
    const expected =
      source === "sweep" && speaker
        ? firstReflections(context.room, speaker.position, context.position)
        : [];
    return reflections(early).map((r) => {
      // 0.35 ms is 12 cm: about how well positions in a room are known.
      const wall = expected
        .filter((b) => Math.abs(b.seconds - r.seconds) < 0.00035)
        .sort(
          (a, b) =>
            Math.abs(a.seconds - r.seconds) - Math.abs(b.seconds - r.seconds)
        )[0];
      return { ...r, wall };
    });
  }, [early, context, source]);
  const curves = useMemo(() => {
    if (!early) return [];
    const at = (values: number[]) =>
      values.map(
        (v, i) =>
          [(early.start + i / early.sampleRate) * 1000, v] as [number, number]
      );
    if (view === "反射") return at(early.envelope);
    if (view === "インパルス") return at(early.impulse);
    let sum = 0;
    const steps = early.impulse.map((v) => {
      sum += v;
      return sum;
    });
    const top = Math.max(...steps.map(Math.abs)) || 1;
    return at(steps.map((v) => v / top));
  }, [early, view]);
  if (!early) return null;
  const end = view === "反射" ? 50 : view === "インパルス" ? 10 : 20;
  return (
    <>
      <Group title="届き始めの音">
        <Segments
          label="表示"
          options={views}
          value={view}
          onChange={setView}
        />
        <LineChart
          label={view}
          units={view === "反射" ? "縦 dB · 横 ms" : "横 ms"}
          curves={[{ name: view, points: curves }]}
          x={{
            min: -2,
            max: end,
            ticks: Array.from({ length: 6 }, (_, i) => (end / 5) * i),
          }}
          y={
            view === "反射"
              ? {
                  min: -40,
                  max: 5,
                  ticks: [-40, -30, -20, -10, 0],
                }
              : { min: -1.1, max: 1.1, ticks: [-1, -0.5, 0, 0.5, 1] }
          }
          read={(v) => (view === "反射" ? decibels(v) : v.toFixed(2))}
          readX={(v) => `${v.toFixed(2)} ms`}
          markers={
            view === "反射"
              ? found.map((r) => ({
                  x: r.seconds * 1000,
                  label: r.wall?.surface ?? "反射",
                }))
              : []
          }
        />
      </Group>
      {found.length > 0 && (
        <Group
          title="強い反射"
          note="直接音より20 dB下まで。面は、登録した部屋の寸法と位置から求めた到達時間が合うものです。"
        >
          <table>
            <thead>
              <tr>
                <th>遅れ</th>
                <th>大きさ</th>
                <th>反射した面</th>
              </tr>
            </thead>
            <tbody>
              {found
                .slice()
                .sort((a, b) => a.seconds - b.seconds)
                .map((r) => (
                  <tr key={r.seconds}>
                    <td>{milliseconds(r.seconds)}</td>
                    <td>{decibels(r.db)}</td>
                    <td>
                      {r.wall ? (
                        <>
                          {r.wall.surface}
                          {r.wall.place.split("、").map((part) => (
                            <small key={part}>{part}</small>
                          ))}
                        </>
                      ) : (
                        "—"
                      )}
                    </td>
                  </tr>
                ))}
            </tbody>
          </table>
        </Group>
      )}
    </>
  );
}

const delays = ["群遅延", "位相"] as const;
function DelayChart({ result }: { result: AnalysisResult }) {
  const [view, setView] = useState<(typeof delays)[number]>("群遅延");
  const { groupDelay, response } = result;
  const hasPhase = response.some((p) => p.phase !== undefined);
  if (!groupDelay?.length && !hasPhase) return null;
  const shown = groupDelay?.length ? view : "位相";
  const x = frequencyScale(20, 1000);
  const points = (of: "delay" | "excess") =>
    (groupDelay ?? [])
      .filter((p) => p.hz <= 1000 && p.hz >= 20)
      .map((p) => [p.hz, p[of] * 1000] as const);
  const all = [...points("delay"), ...points("excess")].map((p) => p[1]);
  const top = Math.max(20, Math.ceil(Math.max(0, ...all) / 20) * 20),
    low = Math.max(-40, Math.min(0, Math.floor(Math.min(0, ...all) / 20) * 20));
  const step = top - low > 120 ? 50 : 20;
  return (
    <Group
      title={shown === "群遅延" ? "低域の遅れ" : "位相"}
      note={
        shown === "群遅延"
          ? "過剰分が平らなところは、PEQで山を下げると響きの長さも一緒に縮みます。"
          : undefined
      }
    >
      {groupDelay?.length && hasPhase ? (
        <Segments
          label="表示"
          options={delays}
          value={view}
          onChange={setView}
        />
      ) : null}
      {shown === "群遅延" ? (
        <LineChart
          label="群遅延"
          units="縦 ms · 横 Hz"
          x={x}
          y={{
            min: low,
            max: top,
            ticks: Array.from(
              { length: Math.floor((top - low) / step) + 1 },
              (_, i) => Math.ceil(low / step) * step + i * step
            ),
          }}
          curves={[
            { name: "全体", points: points("delay") },
            { name: "過剰分", points: points("excess") },
          ]}
          read={(v) => milliseconds(v / 1000)}
          readX={readHertz}
        />
      ) : (
        <LineChart
          label="位相"
          units="縦 ° · 横 Hz"
          x={frequencyScale(20, 20000)}
          y={{
            min: -180,
            max: 180,
            ticks: [-180, -90, 0, 90, 180],
          }}
          curves={[
            {
              name: "位相",
              // The line would otherwise cross the whole chart at every full turn.
              points: response.map((p, i) => [
                p.hz,
                p.phase !== undefined &&
                Math.abs(p.phase - (response[i - 1]?.phase ?? p.phase)) < 180
                  ? p.phase
                  : Number.NaN,
              ]),
            },
          ]}
          read={(v) => `${v.toFixed(0)}°`}
          readX={readHertz}
        />
      )}
    </Group>
  );
}

function Clarity({ result }: { result: AnalysisResult }) {
  const { clarity, sti } = result;
  if (!clarity?.length) return null;
  return (
    <Group
      title="明瞭さ"
      note="C50・C80は、50 ms・80 msまでに届く音とその後の音の比。大きいほど、はっきり聞こえます。"
    >
      {typeof sti === "number" && (
        <Fact label="STI（言葉の聞き取りやすさ 0〜1）">{sti.toFixed(2)}</Fact>
      )}
      <table>
        <thead>
          <tr>
            <th>帯域</th>
            <th>C50</th>
            <th>C80</th>
            <th>D50</th>
            <th>重心</th>
          </tr>
        </thead>
        <tbody>
          {clarity.map((c) => (
            <tr key={c.hz}>
              <td>{c.hz >= 1000 ? `${c.hz / 1000} kHz` : `${c.hz} Hz`}</td>
              <td>{decibels(c.c50)}</td>
              <td>{decibels(c.c80)}</td>
              <td>{(c.d50 * 100).toFixed(0)} %</td>
              <td>{(c.ts * 1000).toFixed(0)} ms</td>
            </tr>
          ))}
        </tbody>
      </table>
    </Group>
  );
}
