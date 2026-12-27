import { useState } from "react";
import { bandOf, comparisonWarnings, repeatability } from "./analysis";
import { ResponseChart } from "./Charts";
import { captureWav } from "./capture";
import { speakerName } from "./defaults";
import {
  download,
  impulseWav,
  reportHTML,
  resultCSV,
  resultText,
} from "./export";
import { describe, formatTime, type Lab, placeName } from "./lab";
import { removeResult, saveResult } from "./local";
import { analyzeLocalCapture, impulseOf } from "./localAnalysis";
import { formats } from "./MeasurePanel";
import { formatFor } from "./playback";
import { describeSignal } from "./receiver";
import type { AnalysisResult } from "./types";
import { ActionRow, Alert, Fact, fixed, Group } from "./ui";

export function InfoSection({
  lab,
  result,
}: {
  lab: Lab;
  result: AnalysisResult;
}) {
  const { context, quality } = result,
    { receiver, input } = context,
    recording = lab.captures.find((c) => c.id === result.localCaptureId);
  const setup = receiver?.setup,
    [removing, setRemoving] = useState(false);
  const file = (extension: string) =>
    `${describe(result).replace(/[^\p{L}\p{N}]+/gu, "-")}.${extension}`;
  return (
    <>
      <Group title="品質">
        {quality.snrDB !== null && (
          <Fact label="SN比">{quality.snrDB.toFixed(1)} dB</Fact>
        )}
        {quality.driftPPM !== null && (
          <Fact label="再生と録音の時計のずれ">
            {fixed(quality.driftPPM, 1)} ppm
          </Fact>
        )}
        {quality.reasons.map((reason) => (
          <p className="row" key={reason}>
            {reason}
          </p>
        ))}
      </Group>
      <Repeatability lab={lab} result={result} />
      <Group title="条件">
        <Fact label="日時">{formatTime(result.createdAt)}</Fact>
        {result.source === "sweep" && (
          <>
            <Fact label="スピーカー">{speakerName(context.speakerId)}</Fact>
            <Fact label="信号">
              {[
                context.format &&
                  formats.find(([id]) => id === context.format)?.[1],
                `${context.profile.sweepSeconds} 秒`,
                `−${Math.abs(context.profile.amplitudeDBFS)} dBFS`,
              ]
                .filter(Boolean)
                .join(" · ")}
            </Fact>
            {context.player && <Fact label="再生">{context.player}</Fact>}
          </>
        )}
        <Fact label="マイク">
          {[
            context.microphone,
            input && input.label !== context.microphone && input.label,
          ]
            .filter(Boolean)
            .join(" · ")}
        </Fact>
        <Fact label="マイクの位置">
          {placeName(result)}（
          {context.position.map((n) => n.toFixed(2)).join(", ")} m）
        </Fact>
        {receiver?.playing && (
          <Fact label="AVアンプ">
            {[
              describeSignal(receiver.playing),
              receiver.playing.volume !== undefined &&
                `音量 ${fixed(receiver.playing.volume, 1)} dB`,
            ]
              .filter(Boolean)
              .join(" · ")}
          </Fact>
        )}
      </Group>
      {setup && (
        <details>
          <summary>測定したときのAVアンプの設定</summary>
          <div className="group">
            {Object.entries(setup.speakers).map(([name, s]) => (
              <Fact key={name} label={name}>
                {[
                  s.distance !== undefined && `${s.distance.toFixed(2)} m`,
                  s.level !== undefined && `${fixed(s.level, 1)} dB`,
                  s.crossover !== undefined && `${s.crossover} Hz`,
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </Fact>
            ))}
            {Object.entries(setup.settings).map(([name, value]) => (
              <Fact key={name} label={name}>
                {value}
              </Fact>
            ))}
          </div>
        </details>
      )}
      <Group title="書き出す">
        <ActionRow
          onClick={() =>
            download(file("txt"), resultText(result), "text/plain")
          }
        >
          周波数応答（REW用テキスト）
        </ActionRow>
        <ActionRow
          onClick={() => download(file("csv"), resultCSV(result), "text/csv")}
        >
          周波数応答（CSV）
        </ActionRow>
        {recording && (
          <>
            <ActionRow
              onClick={() =>
                lab.attempt(async () => {
                  const { samples } = await impulseOf(
                    recording,
                    new AbortController().signal
                  );
                  download(
                    file("ir.wav"),
                    impulseWav(samples, recording.sampleRate)
                  );
                })
              }
            >
              インパルス応答（WAV）
            </ActionRow>
            <ActionRow
              onClick={() =>
                lab.attempt(async () =>
                  download(file("recording.wav"), await captureWav(recording))
                )
              }
            >
              録音（WAV）
            </ActionRow>
          </>
        )}
        <ActionRow
          onClick={() =>
            download(
              file("json"),
              JSON.stringify(result, null, 2),
              "application/json"
            )
          }
        >
          すべての解析結果（JSON）
        </ActionRow>
        <ActionRow
          onClick={() =>
            download(file("html"), reportHTML(result), "text/html")
          }
        >
          レポート（HTML）
        </ActionRow>
      </Group>
      <Group>
        {result.source === "sweep" && (
          <ActionRow
            onClick={() => {
              const { profile, position, positionName, format } = context;
              // The room and the microphone stay as they are described today.
              lab.setContext({
                ...lab.context,
                position,
                positionName,
                profile: {
                  ...lab.context.profile,
                  sweepSeconds: profile.sweepSeconds,
                  amplitudeDBFS: profile.amplitudeDBFS,
                  repeats: profile.repeats,
                },
              });
              lab.change({
                speakers: [context.speakerId],
                format:
                  !format || format === formatFor(context.speakerId)
                    ? "auto"
                    : format,
                ...(input && { input: input.deviceId, channel: input.channel }),
              });
              lab.open("測定");
            }}
          >
            同じ条件で測り直す
          </ActionRow>
        )}
        {recording && (
          <ActionRow
            disabled={lab.job !== null}
            onClick={() =>
              lab.start("解析", async (signal) => {
                const again = await analyzeLocalCapture(recording, signal);
                await saveResult({
                  ...again,
                  id: result.id,
                  createdAt: result.createdAt,
                });
                await lab.reload();
              })
            }
          >
            録音から解析し直す
          </ActionRow>
        )}
        <ActionRow destructive onClick={() => setRemoving(true)}>
          この測定を削除
        </ActionRow>
      </Group>
      {removing && (
        <Alert
          title="この測定を削除しますか？"
          detail={
            recording
              ? "録音も一緒に消えます。元には戻せません。"
              : "元には戻せません。"
          }
          action="削除"
          destructive
          onAction={() =>
            lab.attempt(async () => {
              await removeResult(result);
              await lab.reload();
            })
          }
          onClose={() => setRemoving(false)}
        />
      )}
    </>
  );
}

function Repeatability({ lab, result }: { lab: Lab; result: AnalysisResult }) {
  const alike = lab.results.filter(
    (r) =>
      r.quality.level !== "invalid" &&
      r.source === result.source &&
      comparisonWarnings(r, result).length === 0
  );
  const spread = repeatability(alike.slice(0, 10));
  if (!spread.length) return null;
  const worst = spread.reduce((a, b) => (b.sd > a.sd ? b : a));
  return (
    <Group
      title={`同じ条件の${alike.length}回`}
      note={`ばらつき（標準偏差）は、いちばん大きい${worst.hz.toFixed(0)} Hzで${worst.sd.toFixed(2)} dBです。`}
    >
      <ResponseChart
        label="繰り返しのばらつき"
        {...bandOf(result)}
        curves={[
          {
            name: "平均 + 標準偏差",
            quiet: "solid",
            points: spread.map((p) => ({ hz: p.hz, db: p.mean + p.sd })),
          },
          {
            name: "平均 − 標準偏差",
            quiet: "solid",
            points: spread.map((p) => ({ hz: p.hz, db: p.mean - p.sd })),
          },
          {
            name: "平均",
            points: spread.map((p) => ({ hz: p.hz, db: p.mean })),
          },
        ]}
        height={180}
      />
    </Group>
  );
}
