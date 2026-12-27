import { lazy, Suspense, useState } from "react";
import { listenerDistance, parseResponse, roomModes } from "./analysis";
import { decibels, ResponseChart } from "./Charts";
import { speakerName } from "./defaults";
import type { Lab } from "./lab";
import { sha256 } from "./local";
import { PointRow } from "./MeasurePanel";
import { isSM58 } from "./microphones";
import type { MeasurementContext, Point3, RoomModel } from "./types";
import {
  ActionRow,
  Choice,
  FileRow,
  Group,
  NumberInput,
  NumberRow,
  TextRow,
} from "./ui";

const MeasurementRoom = lazy(() => import("./MeasurementRoom")),
  SpeakerLayouts = lazy(() => import("../visualizer/SpeakerLayouts"));

export function SettingsPanel({ lab }: { lab: Lab }) {
  return (
    <>
      <Room lab={lab} />
      <Speakers lab={lab} />
      <Microphone lab={lab} />
      <Target lab={lab} />
      <Layouts />
    </>
  );
}

function Layouts() {
  const [open, setOpen] = useState(false);
  return (
    <details onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>スピーカー配置のビジュアライザー</summary>
      {open && (
        <div className="group">
          <Suspense fallback={<div className="stage" />}>
            <SpeakerLayouts />
          </Suspense>
        </div>
      )}
    </details>
  );
}

function Room({ lab }: { lab: Lab }) {
  const { context, setContext } = lab,
    { room } = context,
    modes = roomModes(room);
  const change = (patch: Partial<RoomModel>) =>
    setContext({ ...context, room: { ...room, ...patch } });
  return (
    <Group
      title="部屋"
      note="座標は床の中央が0です。Xは右、Yは上、Zは後ろへ向かって増えます。"
    >
      <Suspense fallback={<div className="stage" />}>
        <MeasurementRoom room={room} selected={lab.setup.speakers} />
      </Suspense>
      {(
        [
          ["width", "幅"],
          ["depth", "奥行き"],
          ["height", "高さ"],
        ] as const
      ).map(([key, label]) => (
        <NumberRow
          key={key}
          label={label}
          unit="m"
          min={0.5}
          max={50}
          step={0.05}
          value={room[key]}
          onChange={(value) => change({ [key]: value })}
        />
      ))}
      <NumberRow
        label="室温"
        unit="°C"
        min={-10}
        max={50}
        step={0.5}
        value={room.temperature}
        onChange={(temperature) => change({ temperature })}
      />
      <PointRow
        label="席 [m]"
        name="席"
        value={room.listener}
        onChange={(listener) =>
          setContext({
            ...context,
            room: { ...room, listener },
            // The microphone stays where it is relative to the seat.
            position: context.position.map(
              (n, i) => n + listener[i] - room.listener[i]
            ) as Point3,
          })
        }
      />
      <details>
        <summary>固有振動の周波数</summary>
        <table>
          <thead>
            <tr>
              <th>周波数</th>
              <th>種類</th>
              <th>次数（幅, 奥行き, 高さ）</th>
            </tr>
          </thead>
          <tbody>
            {modes.slice(0, 24).map((m) => (
              <tr key={m.indices}>
                <td>{m.hz.toFixed(1)} Hz</td>
                <td>{m.kind}</td>
                <td>{m.indices}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </Group>
  );
}

function Speakers({ lab }: { lab: Lab }) {
  const { context, setContext } = lab,
    { room } = context;
  const place = (id: string, position: Point3) =>
    setContext({
      ...context,
      room: {
        ...room,
        speakers: room.speakers.map((s) =>
          s.id === id ? { ...s, position } : s
        ),
      },
    });
  return (
    <Group title="スピーカーの位置">
      <table className="positions">
        <thead>
          <tr>
            <th>
              <span className="hidden">スピーカー</span>
            </th>
            <th>X</th>
            <th>Y</th>
            <th>Z</th>
            <th>席から</th>
          </tr>
        </thead>
        <tbody>
          {room.speakers.map(({ id, position }) => (
            <tr key={id}>
              <th>{speakerName(id)}</th>
              {position.map((n, axis) => (
                <td key={["x", "y", "z"][axis]}>
                  <NumberInput
                    label={`${speakerName(id)} ${["X", "Y", "Z"][axis]}`}
                    min={-50}
                    max={50}
                    step={0.05}
                    value={n}
                    onChange={(next) =>
                      place(
                        id,
                        position.map((v, i) =>
                          i === axis ? next : v
                        ) as Point3
                      )
                    }
                  />
                </td>
              ))}
              <td>{listenerDistance(room, position).toFixed(2)} m</td>
            </tr>
          ))}
        </tbody>
      </table>
      <ActionRow
        onClick={() => {
          const [x, , z] = room.listener;
          place("LFE", [x, 0.3, Number((z + 0.6).toFixed(2))]);
        }}
      >
        サブウーファーを席の後ろに置く
      </ActionRow>
    </Group>
  );
}

function Microphone({ lab }: { lab: Lab }) {
  const { context, setContext } = lab,
    { calibration } = context;
  const change = (patch: Partial<MeasurementContext>) =>
    setContext({ ...context, ...patch });
  return (
    <Group
      title="オーディオインターフェースのマイク"
      note={
        isSM58(context) ? (
          <>
            SM58の仕様は50 Hz〜15
            kHzです。UR12ではMIC入力1につなぎ、+48Vとダイレクトモニターを切ります。
            <a
              href="https://pubs.shure.com/view/guide/SM58/en-US.pdf"
              target="_blank"
              rel="noreferrer"
            >
              SM58の仕様
            </a>
            <a
              href="https://download.steinberg.net/downloads_hardware/UR12/UR12_documentation/Manual/ur12_en_om_a0.pdf"
              target="_blank"
              rel="noreferrer"
            >
              UR12の説明書
            </a>
          </>
        ) : undefined
      }
    >
      <Choice
        label="種類"
        value={
          context.microphoneProfile ?? (isSM58(context) ? "sm58" : "unknown")
        }
        options={[
          ["sm58", "SHURE SM58"],
          ["measurement", "測定用マイク"],
          ["unknown", "そのほか"],
        ]}
        onChange={(microphoneProfile) =>
          change({
            microphoneProfile,
            microphone: microphoneProfile === "sm58" ? "SHURE SM58" : "",
            calibration: null,
          })
        }
      />
      {!isSM58(context) && (
        <TextRow
          label="名前"
          value={context.microphone}
          placeholder="型番"
          onChange={(microphone) => change({ microphone })}
        />
      )}
      <TextRow
        label="入力ゲイン"
        value={context.inputGain}
        placeholder="つまみの位置"
        onChange={(inputGain) => change({ inputGain })}
      />
      <TextRow
        label="向き"
        value={context.orientation}
        placeholder="上向き、正面など"
        onChange={(orientation) => change({ orientation })}
      />
      {calibration ? (
        <>
          <Choice
            label={calibration.name}
            value={calibration.orientation}
            options={[
              ["0", "0°用"],
              ["90", "90°用"],
              ["other", "向きの指定なし"],
            ]}
            onChange={(orientation) =>
              change({ calibration: { ...calibration, orientation } })
            }
          />
          <ActionRow destructive onClick={() => change({ calibration: null })}>
            校正ファイルを外す
          </ActionRow>
        </>
      ) : (
        <FileRow
          accept=".txt,.cal,.csv,.frd"
          onFile={(file) =>
            lab.attempt(async () => {
              const bytes = await file.arrayBuffer();
              change({
                calibration: {
                  name: file.name,
                  sha256: await sha256(bytes),
                  points: parseResponse(new TextDecoder().decode(bytes)),
                  orientation: "other",
                },
              });
            })
          }
        >
          校正ファイルを読み込む
        </FileRow>
      )}
    </Group>
  );
}

/** A slightly falling line with some more bass, as most listeners prefer it in a room. */
const houseCurve = [
  { hz: 20, db: 4 },
  { hz: 60, db: 4 },
  { hz: 200, db: 0 },
  { hz: 1000, db: 0 },
  { hz: 20000, db: -4 },
];

function Target({ lab }: { lab: Lab }) {
  const { context, setContext } = lab,
    { profile } = context;
  const change = (target: typeof profile.target) =>
    setContext({ ...context, profile: { ...profile, target } });
  return (
    <Group
      title="目標カーブ"
      note="周波数応答に重ねて表示します。高さは測定に合わせます。"
    >
      {profile.target.length > 0 && (
        <ResponseChart
          label="目標カーブ"
          curves={[{ name: "目標", points: profile.target }]}
          read={decibels}
          height={160}
        />
      )}
      {!profile.target.length && (
        <ActionRow onClick={() => change(houseCurve)}>
          低音を4 dB上げて高音をなだらかに下げる
        </ActionRow>
      )}
      <FileRow
        accept=".txt,.csv,.frd"
        onFile={(file) =>
          lab.attempt(async () => change(parseResponse(await file.text())))
        }
      >
        ファイルを読み込む
      </FileRow>
      {profile.target.length > 0 && (
        <ActionRow destructive onClick={() => change([])}>
          目標カーブを外す
        </ActionRow>
      )}
    </Group>
  );
}
