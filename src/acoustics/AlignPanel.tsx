import { useMemo, useState } from "react";
import { type AlignmentRow, alignment } from "./alignment";
import { decibels, LineChart } from "./Charts";
import { speakerName } from "./defaults";
import { groupResults, inputOf, type Lab, nameOf, playerOf } from "./lab";
import { DeviceRows } from "./MeasurePanel";
import { isPhone, isSM58, PHONE_BASS_LOSS } from "./microphones";
import { hasNative } from "./native";
import { applyReceiverSetup } from "./receiver";
import { tuneSubwoofer } from "./tuning";
import {
  ActionRow,
  Alert,
  Choice,
  Fact,
  fixed,
  Group,
  Toggle,
  useSignal,
} from "./ui";

export function AlignPanel({ lab }: { lab: Lab }) {
  return (
    <>
      <Speakers lab={lab} />
      <Subwoofer lab={lab} />
    </>
  );
}

/** Writes to the receiver. That takes some seconds, in which nothing else may use it. */
function useWriting(lab: Lab) {
  const [writing, setWriting] = useState(false);
  const write = (
    changes: Parameters<typeof applyReceiverSetup>[0],
    then: () => void
  ) =>
    lab.start("書き込み", async () => {
      setWriting(true);
      await applyReceiverSetup(changes).finally(() => setWriting(false));
      then();
    });
  return [writing, write] as const;
}

const metres = (m: number) => `${m.toFixed(2)} m`;
/** What differs enough for the receiver to take it. */
const changed = (row: AlignmentRow) => ({
  distance:
    row.distance !== undefined &&
    Math.abs(row.distance - (row.current?.distance ?? 0)) > 0.005,
  level:
    row.level !== undefined &&
    Math.abs(row.level - (row.current?.level ?? 0)) > 0.25,
});

/** Arrival and level of every loudspeaker of one run, and what the receiver should be told. */
function Speakers({ lab }: { lab: Lab }) {
  const runs = useMemo(
      () =>
        groupResults(
          lab.results.filter(
            (r) => r.source === "sweep" && r.quality.level !== "invalid"
          )
        ).filter(
          (g) => new Set(g.results.map((r) => r.context.speakerId)).size > 1
        ),
      [lab.results]
    ),
    [key, setKey] = useState("");
  const run = runs.find((r) => r.key === key) ?? runs[0],
    vocal = !!run && isSM58(run.results[0].context);
  const rows = useMemo(() => (run ? alignment(run.results) : []), [run]);
  const [distances, setDistances] = useState(true),
    [chosen, setLevels] = useState<boolean>(),
    // A vocal microphone hears loudspeakers beside and behind it more softly.
    levels = chosen ?? !vocal,
    [asking, setAsking] = useState(false),
    [written, setWritten] = useState(false),
    [writing, write] = useWriting(lab);
  if (!run)
    return (
      <Group title="距離とレベル">
        <p className="row quiet">
          2本以上のスピーカーを続けて測ると、到達時間とレベルの差を比べられます。
        </p>
        <ActionRow onClick={() => lab.open("測定")}>測定する</ActionRow>
      </Group>
    );
  const changes = {
    distances: Object.fromEntries(
      rows.flatMap((r) =>
        distances &&
        r.channel &&
        r.distance !== undefined &&
        changed(r).distance
          ? [[r.channel, r.distance]]
          : []
      )
    ),
    levels: Object.fromEntries(
      rows.flatMap((r) =>
        levels && r.channel && r.level !== undefined && changed(r).level
          ? [[r.channel, r.level]]
          : []
      )
    ),
  };
  const count = new Set([
    ...Object.keys(changes.distances),
    ...Object.keys(changes.levels),
  ]).size;
  const known = rows.some((r) => r.current),
    inverted = rows.filter((r) => r.inverted);
  // What spoke against a sweep speaks against its values here too.
  const doubts = new Map<string, string[]>();
  for (const r of run.results)
    for (const note of r.context.receiver?.notes ?? [])
      doubts.set(note, [...(doubts.get(note) ?? []), nameOf(r)]);
  const arrow = (now: number, next: number | undefined, digits: number) => (
    <>
      {fixed(now, digits)}
      {next !== undefined && <small>→ {fixed(next, digits)}</small>}
    </>
  );
  return (
    <>
      <Group
        title="距離とレベル"
        note={
          <>
            {speakerName(rows[0]?.speaker ?? "FL")}
            を基準にした差です。SWは、LFEで10 dB大きく鳴る分を差し引いています。
            {isPhone(run.results[0].context) &&
              `iPhoneのマイクがSWの低音を小さく録る分（約${PHONE_BASS_LOSS} dB）は足しています。`}
            {rows.some((r) => r.shared) &&
              "高さが6本の構成では1つの信号が前後のスピーカーにまたがって鳴るため、高さの補正値は出しません。"}
          </>
        }
      >
        <Choice
          label="測定"
          value={run.key}
          options={runs.map((r) => [r.key, r.title] as const)}
          onChange={(next) => {
            setKey(next);
            setLevels(undefined);
            setWritten(false);
          }}
        />
        <table>
          <thead>
            <tr>
              <th>
                <span className="hidden">スピーカー</span>
              </th>
              <th>到達</th>
              <th>レベル</th>
              {known && <th>距離 [m]</th>}
              {known && <th>補正 [dB]</th>}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.speaker}>
                <th>{speakerName(r.speaker)}</th>
                <td>
                  {r.late === null ? "—" : `${fixed(r.late * 1000, 2)} ms`}
                </td>
                <td>{r.louder === null ? "—" : decibels(r.louder)}</td>
                {known && (
                  <td>
                    {r.current?.distance === undefined
                      ? "—"
                      : arrow(
                          r.current.distance,
                          changed(r).distance ? r.distance : undefined,
                          2
                        )}
                  </td>
                )}
                {known && (
                  <td>
                    {r.current?.level === undefined
                      ? "—"
                      : arrow(
                          r.current.level,
                          changed(r).level ? r.level : undefined,
                          1
                        )}
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
        {known && (
          <>
            <Toggle
              label="距離を合わせる"
              checked={distances}
              onChange={setDistances}
            />
            <Toggle
              label="レベルを合わせる"
              checked={levels}
              onChange={setLevels}
            />
            {writing ? (
              <output className="row">書き込んでいます</output>
            ) : (
              <ActionRow
                disabled={!count || lab.job !== null || !lab.receiver}
                onClick={() => setAsking(true)}
              >
                AVアンプに書き込む
              </ActionRow>
            )}
          </>
        )}
      </Group>
      {!known && (
        <p className="note">
          AVアンプにつないで測ると、いまの設定からの補正値も出ます。
        </p>
      )}
      {inverted.length > 0 && (
        <p className="note">
          {inverted.map((r) => speakerName(r.speaker)).join("・")}
          は、基準と逆向きに動き始めています。スピーカーケーブルの＋と−を確かめてください。
        </p>
      )}
      {[...doubts].map(([note, names]) => (
        <p className="note" key={note}>
          {names.join("・")}: {note}。
        </p>
      ))}
      {vocal && (
        <p className="note">
          SM58は向きで感度が変わるので、レベルの差は目安です。
          {!run.results[0].context.calibration &&
            rows.some((r) => r.speaker === "LFE") &&
            "100 Hzより下も小さく録れるので、SWのレベルは比べません。"}
        </p>
      )}
      {written && (
        <p className="note">
          書き込みました。もう一度測ると、そろったか確かめられます。
        </p>
      )}
      {asking && (
        <Alert
          title={`${count}チャンネルの設定を書き換えますか？`}
          detail="元の値は「アンプ」の「スピーカーの構成」から戻せます。"
          action="書き込む"
          onAction={() => {
            setWritten(false);
            write(changes, () => setWritten(true));
          }}
          onClose={() => setAsking(false)}
        />
      )}
    </>
  );
}

/** Finds the subwoofer distance at which it adds up best with a front loudspeaker. */
function Subwoofer({ lab }: { lab: Lab }) {
  const state = useSignal(lab.tuning),
    [speaker, setSpeaker] = useState("FL"),
    [writing, write] = useWriting(lab);
  const player = playerOf(lab),
    { input, channel } = inputOf(lab),
    running = lab.job === "距離";
  const search = () =>
    lab.start("距離", async (signal) => {
      if (!player) return;
      const { best } = await tuneSubwoofer({
        endpoint: player.id,
        input: input?.id ?? "",
        channel,
        speaker,
        amplitudeDBFS: lab.context.profile.amplitudeDBFS,
        signal,
        onStart: ({ crossover, current, total }) =>
          lab.tuning.set({
            speaker,
            crossover,
            before: current,
            total,
            points: [],
          }),
        onPoint: (point) => {
          const now = lab.tuning.value;
          if (now) lab.tuning.set({ ...now, points: [...now.points, point] });
        },
      });
      const now = lab.tuning.value;
      if (now) lab.tuning.set({ ...now, best });
    });
  const points = state?.points
    .map((p) => [p.distance, p.db] as const)
    .sort((a, b) => a[0] - b[0]);
  const top = Math.ceil(Math.max(...(points ?? []).map((p) => p[1])));
  return (
    <Group
      title="サブウーファーの距離"
      note="前のスピーカーとサブウーファーから同時に低音を鳴らし、クロスオーバー付近でいちばん大きく重なる距離を探してAVアンプに設定します。約1分半かかります。"
    >
      {state && points && points.length > 1 && (
        <LineChart
          label="距離ごとの重なりの大きさ"
          units="縦 dB · 横 距離"
          curves={[{ name: "大きさ", points }]}
          x={{
            min: Math.min(...points.map((p) => p[0])) - 0.1,
            max: Math.max(...points.map((p) => p[0])) + 0.1,
            ticks: Array.from({ length: 19 }, (_, i) => i).filter(
              (m) =>
                m >= Math.min(...points.map((p) => p[0])) - 0.1 &&
                m <= Math.max(...points.map((p) => p[0])) + 0.1
            ),
            format: (m) => `${m} m`,
          }}
          y={{
            min: top - 15,
            max: top + 1,
            ticks: [top - 15, top - 10, top - 5, top],
            format: (v) => fixed(v - top),
          }}
          markers={[
            { x: state.before, label: "元の距離" },
            ...(state.best
              ? [
                  {
                    x: state.best.distance,
                    label: "見つけた距離",
                    strong: true,
                  },
                ]
              : []),
          ]}
          read={(v) => decibels(v - top)}
          readX={metres}
          height={200}
        />
      )}
      {running ? (
        <>
          <output className="row">
            {state?.points.length
              ? `${state.points.length} / ${state.total}`
              : "準備しています"}
          </output>
          <ActionRow destructive onClick={lab.stop}>
            停止
          </ActionRow>
        </>
      ) : (
        <>
          {state?.best && (
            <>
              <Fact
                label={`${speakerName(state.speaker)} · ${state.crossover} Hz`}
              >
                {metres(state.before)} → {metres(state.best.distance)}
              </Fact>
              {writing ? (
                <output className="row">書き込んでいます</output>
              ) : (
                state.best.distance !== state.before && (
                  <ActionRow
                    disabled={lab.job !== null}
                    onClick={() =>
                      write({ distances: { SW: state.before } }, () =>
                        lab.tuning.set(null)
                      )
                    }
                  >
                    元の{metres(state.before)}に戻す
                  </ActionRow>
                )
              )}
            </>
          )}
          <Choice
            label="重ねるスピーカー"
            value={speaker}
            options={[
              ["FL", "FL"],
              ["FR", "FR"],
              ["C", "C"],
            ]}
            onChange={setSpeaker}
          />
          {hasNative() && <DeviceRows lab={lab} />}
          <ActionRow
            disabled={!player || !input || !lab.receiver || lab.job !== null}
            onClick={search}
          >
            探す
          </ActionRow>
        </>
      )}
    </Group>
  );
}
