import { useState } from "react";
import { parseResponse } from "./analysis";
import { InputSession, levelOf, type MicrophoneInput } from "./capture";
import { speakerName } from "./defaults";
import { impulseResult } from "./impulse";
import {
  formatTime,
  inputOf,
  type Lab,
  nameOf,
  OTHER,
  playerOf,
  type Setup,
  useStopOnLeave,
} from "./lab";
import { saveResult, sha256 } from "./local";
import { pause, runMeasurement } from "./measurement";
import {
  appTab,
  hasNative,
  native,
  type StimulusRecord,
  shareSignal,
} from "./native";
import {
  formatFor,
  makeSignal,
  type Playback,
  play,
  profileFor,
  unreachable,
} from "./playback";
import {
  describeSignal,
  hasSignal,
  type ReceiverPlaying,
  receiverPlaying,
} from "./receiver";
import { SpeakerMap } from "./SpeakerMap";
import type { AnalysisResult, MeasurementContext, Point3 } from "./types";
import {
  ActionRow,
  Choice,
  Fact,
  FileRow,
  fixed,
  Group,
  LevelBar,
  NumberInput,
  Segments,
  TextRow,
  useSignal,
} from "./ui";

/** Microphone positions around the seat; averaging over them evens out what is true for one point only. */
const points: [name: string, offset: Point3][] = [
  ["リスニング位置", [0, 0, 0]],
  ["左 30 cm", [-0.3, 0, 0]],
  ["右 30 cm", [0.3, 0, 0]],
  ["前 30 cm", [0, 0, -0.3]],
  ["後ろ 30 cm", [0, 0, 0.3]],
];
export const formats: [Setup["format"], string][] = [
  ["auto", "自動"],
  ["stereo", "ステレオ"],
  ["multiCh", "7.1ch PCM"],
  ["dolbyAtmos", "Dolby Atmos"],
];

/** The settings describe a microphone behind an audio interface. The iPhone's own needs no description. */
export const withInput = (
  context: MeasurementContext,
  input: MicrophoneInput | undefined
): MeasurementContext =>
  input?.kind === "builtin"
    ? {
        ...context,
        microphone: input.name,
        microphoneProfile: "unknown",
        calibration: null,
        inputGain: "",
        orientation: "",
      }
    : context;

/** Loops pink noise from one loudspeaker until stopped. */
export async function playNoise(
  endpoint: string,
  speaker: string,
  { profile }: MeasurementContext,
  signal: AbortSignal
): Promise<Playback> {
  const { startHz, endHz } = profileFor(speaker, profile);
  const asset = await makeSignal({
    speaker,
    format: formatFor(speaker),
    signal: "noise",
    sweep: {
      startHz,
      endHz,
      amplitudeDBFS: Math.min(-20, profile.amplitudeDBFS),
    },
  });
  return play(endpoint, asset, `${speakerName(speaker)} · ピンクノイズ`, {
    signal,
    loop: true,
  });
}

function LevelMeter({ lab }: { lab: Lab }) {
  const { peakDBFS } = useSignal(lab.level);
  return (
    <div className="row meter">
      <LevelBar label="入力の大きさ" db={peakDBFS} />
      <span className="value">
        {peakDBFS > -150 ? `${fixed(peakDBFS)} dB` : "—"}
      </span>
    </div>
  );
}

/** Which Apple TV, which microphone and where it stands. */
export function DeviceRows({ lab }: { lab: Lab }) {
  const { endpoints, inputs, change, receiver } = lab,
    paired = endpoints.filter((e) => e.paired),
    { input, channel } = inputOf(lab);
  const busy = lab.job !== null;
  return (
    <>
      <Choice
        label="再生"
        value={playerOf(lab)?.id ?? OTHER}
        disabled={busy}
        options={[
          ...paired.map(
            (e) =>
              [e.id, e.online ? e.name : `${e.name}（見つかりません）`] as const
          ),
          [OTHER, "ほかの機器"],
        ]}
        onChange={(player) => change({ player })}
      />
      {!paired.length && (
        <a className="row action" href={appTab("devices")}>
          Apple TVをペアリング
        </a>
      )}
      <Choice
        label="マイク"
        value={input?.id ?? ""}
        disabled={busy || !inputs.length}
        options={
          inputs.length
            ? inputs.map((i) => [i.id, i.name] as const)
            : [["", "見つかりません"]]
        }
        onChange={(id) => change({ input: id, channel: 1 })}
      />
      {input && input.channels > 1 && (
        <Choice
          label="入力端子"
          value={channel}
          disabled={busy}
          options={Array.from(
            { length: input.channels },
            (_, i) => [i + 1, String(i + 1)] as const
          )}
          onChange={(channel) => change({ channel })}
        />
      )}
      {receiver ? (
        <Fact label="AVアンプ">
          {!receiver.on
            ? "電源が入っていません"
            : receiver.muted
              ? "ミュート中"
              : receiver.volume !== undefined
                ? `音量 ${fixed(receiver.volume, 1)} dB`
                : "接続しています"}
        </Fact>
      ) : (
        <a className="row action" href={appTab("devices")}>
          AVアンプに接続
        </a>
      )}
    </>
  );
}

function PositionRows({ lab }: { lab: Lab }) {
  const { context, setContext } = lab,
    { listener } = context.room,
    known = points.some(([name]) => name === context.positionName);
  return (
    <>
      <Choice
        label="マイクの位置"
        value={known ? (context.positionName ?? "") : ""}
        disabled={lab.job !== null}
        options={[
          ...points.map(([name]) => [name, name] as const),
          ["", "そのほか"],
        ]}
        onChange={(positionName) => {
          const offset = points.find(([name]) => name === positionName)?.[1];
          setContext({
            ...context,
            positionName,
            position: offset
              ? (listener.map((n, i) => n + offset[i]) as Point3)
              : context.position,
          });
        }}
      />
      {!known && (
        <>
          <TextRow
            label="名前"
            value={context.positionName ?? ""}
            placeholder="測定点"
            onChange={(positionName) =>
              setContext({ ...context, positionName })
            }
          />
          <PointRow
            label="座標 [m]"
            name="マイク"
            value={context.position}
            onChange={(position) => setContext({ ...context, position })}
          />
        </>
      )}
    </>
  );
}

/** Three coordinates in one row. */
export const PointRow = ({
  label,
  name,
  value,
  onChange,
}: {
  label: string;
  name: string;
  value: Point3;
  onChange(value: Point3): void;
}) => (
  <div className="row point">
    <span>{label}</span>
    {value.map((n, axis) => (
      <NumberInput
        key={["x", "y", "z"][axis]}
        label={`${name} ${["X", "Y", "Z"][axis]}`}
        min={-100}
        max={100}
        value={n}
        onChange={(next) =>
          onChange(value.map((v, i) => (i === axis ? next : v)) as Point3)
        }
      />
    ))}
  </div>
);

function Progress({ lab }: { lab: Lab }) {
  const { step, receiver, played } = useSignal(lab.run);
  return (
    <Group>
      <div className="progress">
        <strong>{step ? speakerName(step.speaker) : "準備しています"}</strong>
        {step && step.total > 1 && (
          <span>
            {step.index + 1} / {step.total}
          </span>
        )}
      </div>
      <output className="row">{step?.text ?? "…"}</output>
      <LevelMeter lab={lab} />
      {receiver && hasSignal(receiver) && (
        <Fact label="AVアンプ">{describeSignal(receiver)}</Fact>
      )}
      {played && <ActionRow onClick={played}>再生が終わった</ActionRow>}
      <ActionRow destructive onClick={lab.stop}>
        停止
      </ActionRow>
    </Group>
  );
}

function Finished({ lab }: { lab: Lab }) {
  const { results: ids } = useSignal(lab.run),
    results = ids.flatMap((id) => lab.results.find((r) => r.id === id) ?? []);
  if (!results.length) return null;
  return (
    <Group title="測り終えたスピーカー">
      {results.map((r) => (
        <button
          type="button"
          key={r.id}
          className="row link"
          onClick={() => {
            lab.select(r.id);
            lab.open("解析");
          }}
        >
          <span>{nameOf(r)}</span>
          <span className="value">
            {r.quality.level === "invalid"
              ? "使えません"
              : r.quality.snrDB !== null &&
                `SN比 ${r.quality.snrDB.toFixed(0)} dB`}
          </span>
        </button>
      ))}
    </Group>
  );
}

/** Response and impulse files from other programs. */
function Import({ lab }: { lab: Lab }) {
  const keep = async (result: AnalysisResult) => {
    await saveResult(result);
    await lab.reload();
    lab.select(result.id);
    lab.open("解析");
  };
  return (
    <Group
      title="読み込む"
      note="REWなどで測ったデータも、同じ画面で比べられます。"
    >
      <FileRow
        accept=".txt,.csv,.frd"
        onFile={(file) =>
          lab.attempt(async () => {
            if (file.size > 20 * 1024 * 1024)
              throw new Error("20 MB以下のファイルを選んでください");
            await keep({
              schemaVersion: 1,
              id: crypto.randomUUID(),
              sessionId: crypto.randomUUID(),
              createdAt: new Date().toISOString(),
              version: "web-import/1.0.0",
              source: "frequency-import",
              title: file.name,
              context: structuredClone(lab.context),
              response: parseResponse(await file.text()),
              quality: {
                level: "relative",
                reasons: ["ほかで測られた周波数応答です"],
                snrDB: null,
                clippedSamples: 0,
                driftPPM: null,
              },
              delaySeconds: null,
              rawArtifactId: null,
            });
          })
        }
      >
        周波数応答（TXT・FRD・CSV）
      </FileRow>
      <FileRow
        accept=".wav"
        onFile={(file) =>
          lab.attempt(async () => {
            if (file.size > 512 * 1024 * 1024)
              throw new Error("512 MB以下のファイルを選んでください");
            const bytes = await file.arrayBuffer();
            await keep(
              impulseResult(file.name, bytes, await sha256(bytes), lab.context)
            );
          })
        }
      >
        インパルス応答（WAV）
      </FileRow>
    </Group>
  );
}

export function MeasurePanel({ lab }: { lab: Lab }) {
  const { context, setContext, setup, change, job } = lab,
    { profile, room } = context;
  const [mode, setMode] = useState<"スイープ" | "ノイズ">(
      job === "ノイズ" ? "ノイズ" : "スイープ"
    ),
    [assets, setAssets] = useState<StimulusRecord[]>(),
    [assetId, setAssetId] = useState("");
  const { step, results } = useSignal(lab.run);
  const player = playerOf(lab),
    { input, channel } = inputOf(lab),
    asset = assets?.find((a) => a.id === assetId);
  const available = (id: string) => !player || !unreachable.includes(id);
  const speakers = asset
    ? [asset.context.speakerId]
    : // In the order of the room, so that a run does not depend on the order of the taps.
      room.speakers
        .map((s) => s.id)
        .filter((id) => setup.speakers.includes(id) && available(id))
        .slice(0, player ? undefined : 1);
  const silence = () => lab.level.set({ peakDBFS: -160, rmsDBFS: -160 });

  const measure = () =>
    lab.start("測定", async (signal) => {
      let played = () => {};
      const waiting = new Promise<void>((resolve) => {
        played = resolve;
      });
      lab.run.set({ results: [], played: player ? undefined : played });
      const failures = await runMeasurement({
        endpoint: player ?? null,
        context: withInput(context, input),
        speakers,
        format:
          setup.format !== "auto"
            ? setup.format
            : player
              ? undefined
              : "stereo",
        asset,
        input: input?.id ?? "",
        channel,
        signal,
        played: waiting,
        onStep: (next) => lab.run.set({ ...lab.run.value, step: next }),
        onLevel: (level) => lab.level.set(level),
        onSignal: (receiver) => lab.run.set({ ...lab.run.value, receiver }),
        onResult: async (result) => {
          await saveResult(result);
          await lab.reload();
          // The results that follow do not take the place of one that is being read.
          if (!lab.run.value.results.length) lab.select(result.id);
          lab.run.set({
            ...lab.run.value,
            results: [...lab.run.value.results, result.id],
          });
        },
      }).finally(() => {
        silence();
        lab.run.set({ results: lab.run.value.results });
      });
      if (failures.length)
        throw new Error(`解析できませんでした — ${failures.join("、")}`);
    });

  useStopOnLeave(lab, "ノイズ");
  const [sounding, setSounding] = useState<{
    speaker: string;
    receiver?: ReceiverPlaying;
  }>();
  const noise = (speaker: string) => {
    if (!player) return;
    lab.start("ノイズ", async (signal) => {
      setSounding({ speaker });
      const session = new InputSession(
        (samples) => {
          if (samples.length) lab.level.set(levelOf(samples));
        },
        // Hearing the noise is enough; the level is an extra.
        () => silence()
      );
      let playback: Playback | undefined;
      try {
        await session.start(input?.id ?? "", channel).catch(() => {});
        playback = await playNoise(player.id, speaker, context, signal);
        for (;;) {
          await pause(1000, signal);
          if (playback.failure) throw new Error(playback.failure);
          const receiver = await receiverPlaying().catch(() => null);
          if (receiver) setSounding({ speaker, receiver });
        }
      } finally {
        await playback?.stop();
        await session.stop();
        setSounding(undefined);
        silence();
      }
    });
  };

  const all = room.speakers.map((s) => s.id).filter(available),
    everything = all.every((id) => setup.speakers.includes(id));
  return (
    <>
      <Segments
        label="鳴らす音"
        options={["スイープ", "ノイズ"]}
        value={mode}
        disabled={job !== null}
        onChange={setMode}
      />
      <Group
        note={
          player &&
          room.speakers.some((s) => unreachable.includes(s.id)) &&
          "TMLとTMRは、Apple TVから単独では鳴らせません。"
        }
      >
        <SpeakerMap
          room={room}
          chosen={mode === "ノイズ" ? [] : speakers}
          active={mode === "ノイズ" ? sounding?.speaker : step?.speaker}
          done={
            job === "測定"
              ? results.flatMap(
                  (id) =>
                    lab.results.find((r) => r.id === id)?.context.speakerId ??
                    []
                )
              : []
          }
          available={available}
          disabled={
            mode === "ノイズ"
              ? !player || (job !== null && job !== "ノイズ")
              : job !== null || !!asset
          }
          onPick={(id) => {
            if (mode === "ノイズ") {
              if (sounding?.speaker === id) lab.stop();
              else if (job) {
                // The next noise starts once this one has ended.
                lab.stop();
                lab.next(() => noise(id));
              } else noise(id);
            } else if (!player) change({ speakers: [id] });
            else
              change({
                speakers: setup.speakers.includes(id)
                  ? setup.speakers.filter((s) => s !== id)
                  : [...setup.speakers, id],
              });
          }}
        />
        {mode === "スイープ" && player && !asset && (
          <ActionRow
            disabled={job !== null}
            onClick={() => change({ speakers: everything ? ["FL"] : all })}
          >
            {everything ? "FLだけを選ぶ" : "すべて選ぶ"}
          </ActionRow>
        )}
      </Group>

      {job === "測定" ? (
        <Progress lab={lab} />
      ) : mode === "ノイズ" ? (
        <Group>
          {sounding ? (
            <>
              <LevelMeter lab={lab} />
              {sounding.receiver && hasSignal(sounding.receiver) && (
                <Fact label="AVアンプ">
                  {describeSignal(sounding.receiver)}
                </Fact>
              )}
              <ActionRow destructive onClick={lab.stop}>
                停止
              </ActionRow>
            </>
          ) : (
            <p className="row quiet">
              {player
                ? "スピーカーを選ぶと、そこからピンクノイズが鳴ります。"
                : "ノイズはApple TVから鳴らします。"}
            </p>
          )}
        </Group>
      ) : (
        <button
          type="button"
          className="primary"
          disabled={!hasNative() || job !== null || !speakers.length || !input}
          onClick={measure}
        >
          {speakers.length > 1 ? `${speakers.length}本を測定` : "測定を開始"}
        </button>
      )}
      {job !== "測定" && <Finished lab={lab} />}

      {hasNative() ? (
        <Group title={mode === "スイープ" ? "機器と位置" : "機器"}>
          <DeviceRows lab={lab} />
          {!player && mode === "スイープ" && (
            <ActionRow
              disabled={
                job !== null ||
                !speakers[0] ||
                unreachable.includes(speakers[0])
              }
              onClick={() =>
                lab.attempt(async () => {
                  const [speaker] = speakers;
                  shareSignal(
                    await makeSignal({
                      speaker,
                      format: formatFor(
                        speaker,
                        setup.format === "auto" ? "stereo" : setup.format
                      ),
                      signal: "sweep",
                      reference: "FL",
                      sweep: profileFor(speaker, profile),
                    })
                  );
                })
              }
            >
              {speakerName(speakers[0] ?? "")}のテスト信号を書き出す
            </ActionRow>
          )}
          {mode === "スイープ" && <PositionRows lab={lab} />}
        </Group>
      ) : (
        <p className="note">測定はiPhoneアプリで行います。</p>
      )}

      {mode === "スイープ" && (
        <>
          <details
            onToggle={(e) => {
              if (e.currentTarget.open && !assets && hasNative())
                lab.attempt(async () =>
                  setAssets(await native<StimulusRecord[]>("stimulus.list"))
                );
            }}
          >
            <summary>測定の詳細</summary>
            <div className="group">
              <Choice
                label="信号の形式"
                value={setup.format}
                disabled={job !== null || !!asset}
                options={formats}
                onChange={(format) => change({ format })}
              />
              <Choice
                label="スイープの長さ"
                value={profile.sweepSeconds}
                disabled={job !== null || !!asset}
                options={[...new Set([5, 10, 20, 30, profile.sweepSeconds])]
                  .sort((a, b) => a - b)
                  .map((s) => [s, `${s} 秒`] as const)}
                onChange={(sweepSeconds) =>
                  setContext({
                    ...context,
                    profile: { ...profile, sweepSeconds },
                  })
                }
              />
              <Choice
                label="回数"
                value={profile.repeats}
                disabled={job !== null}
                options={[1, 2, 3, 4, 5].map((n) => [n, `${n} 回`] as const)}
                onChange={(repeats) =>
                  setContext({ ...context, profile: { ...profile, repeats } })
                }
              />
              <Choice
                label="信号の大きさ"
                value={profile.amplitudeDBFS}
                disabled={job !== null || !!asset}
                options={[
                  ...new Set([
                    -40,
                    -35,
                    -30,
                    -25,
                    -20,
                    -15,
                    profile.amplitudeDBFS,
                  ]),
                ]
                  .sort((a, b) => a - b)
                  .map((db) => [db, `−${-db} dBFS`] as const)}
                onChange={(amplitudeDBFS) =>
                  setContext({
                    ...context,
                    profile: { ...profile, amplitudeDBFS },
                  })
                }
              />
              {assets && (
                <>
                  <Choice
                    label="信号"
                    value={assetId}
                    disabled={job !== null}
                    options={[
                      ["", "アプリで作る"],
                      ...assets.map(
                        (a) =>
                          [
                            a.id,
                            `${speakerName(a.context.speakerId)} · ${a.filename}`,
                          ] as const
                      ),
                    ]}
                    onChange={setAssetId}
                  />
                  <ActionRow
                    disabled={job !== null}
                    onClick={() =>
                      lab.attempt(async () => {
                        const [speaker = "FL"] = speakers;
                        const added = await native<StimulusRecord>(
                          "stimulus.import",
                          {
                            mediaProfile: formatFor(
                              speaker,
                              setup.format === "auto" ? undefined : setup.format
                            ),
                            context: {
                              ...context,
                              speakerId: speaker,
                              referenceSpeaker: "FL",
                              profile: profileFor(speaker, profile),
                            },
                          }
                        );
                        setAssets(
                          await native<StimulusRecord[]>("stimulus.list")
                        );
                        setAssetId(added.id);
                      })
                    }
                  >
                    {speakerName(speakers[0] ?? "FL")}用の信号ファイルを追加
                  </ActionRow>
                  {asset && (
                    <ActionRow
                      destructive
                      disabled={job !== null}
                      onClick={() =>
                        lab.attempt(async () => {
                          await native("stimulus.remove", { id: asset.id });
                          setAssetId("");
                          setAssets(
                            await native<StimulusRecord[]>("stimulus.list")
                          );
                        })
                      }
                    >
                      「{asset.filename}」を削除
                    </ActionRow>
                  )}
                </>
              )}
            </div>
            {asset && (
              <p className="note">
                {formatTime(asset.createdAt)}
                に追加。そのとき選んでいた長さと大きさのスイープとして解析します。
              </p>
            )}
          </details>
          <Import lab={lab} />
        </>
      )}
    </>
  );
}
