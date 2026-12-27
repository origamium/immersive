import { lazy, Suspense, useMemo, useState } from "react";
import { doubtful, ResultPicker } from "./AnalysisPanel";
import {
  bandOf,
  comparisonWarnings,
  interpolate,
  responseDistance,
  smooth,
  waterfallTop,
} from "./analysis";
import {
  decibels,
  frequencyScale,
  LineChart,
  ResponseChart,
  readHertz,
} from "./Charts";
import { captureWav } from "./capture";
import { initialContext, restoredContext, speakerName } from "./defaults";
import {
  download,
  exportBackup,
  observationCSV,
  restoreBackup,
} from "./export";
import {
  describe,
  formatTime,
  groupResults,
  type Lab,
  nameOf,
  type ResultGroup,
  useDetails,
} from "./lab";
import { ncText } from "./live";
import {
  putLocal,
  removeCapture,
  removeLocal,
  removeResult,
  saveResult,
} from "./local";
import { analyzeLocalCapture } from "./localAnalysis";
import type { AnalysisResult, Experiment } from "./types";
import {
  ActionRow,
  Alert,
  Fact,
  FileRow,
  fixed,
  Group,
  Segments,
  TextRow,
} from "./ui";

const WaterfallView = lazy(() => import("./WaterfallView"));

export function HistoryPanel({ lab }: { lab: Lab }) {
  const [pair, setPair] = useState<{ before?: string; after?: string }>({});
  const after = lab.results.find((r) => r.id === (pair.after ?? lab.selected)),
    before =
      lab.results.find((r) => r.id === pair.before) ??
      // The last time that this loudspeaker was measured before.
      lab.results.find(
        (r) =>
          after &&
          r.createdAt < after.createdAt &&
          r.source === after.source &&
          r.context.speakerId === after.context.speakerId &&
          (!r.context.run || r.context.run.id !== after.context.run?.id)
      );
  return (
    <>
      <Runs lab={lab} />
      {lab.results.length > 1 && (
        <Group title="変更の前と後">
          <ResultPicker
            lab={lab}
            label="変更前"
            value={before?.id ?? ""}
            exclude={before ? undefined : after?.id}
            none={before ? undefined : "選ぶ"}
            onChange={(id) =>
              // Choosing the other one swaps them.
              setPair({
                before: id,
                after: id === after?.id ? before?.id : after?.id,
              })
            }
          />
          <ResultPicker
            lab={lab}
            label="変更後"
            value={after?.id ?? ""}
            onChange={(id) =>
              setPair({
                before: id === before?.id ? after?.id : before?.id,
                after: id,
              })
            }
          />
          {before && after && (
            <Comparison
              key={before.id + after.id}
              lab={lab}
              before={before}
              after={after}
            />
          )}
        </Group>
      )}
      {after && (
        <Similar
          lab={lab}
          result={after}
          onPick={(id) => setPair({ before: id, after: after.id })}
        />
      )}
      <Log
        lab={lab}
        onOpen={(e) => setPair({ before: e.beforeId, after: e.afterId })}
      />
      <Observations lab={lab} />
      <Recordings lab={lab} />
      <Backup lab={lab} />
    </>
  );
}

function Runs({ lab }: { lab: Lab }) {
  const [search, setSearch] = useState(""),
    [editing, setEditing] = useState(false),
    [count, setCount] = useState(8),
    [removing, setRemoving] = useState<ResultGroup>();
  const groups = useMemo(() => groupResults(lab.results), [lab.results]);
  const names = (g: ResultGroup) => g.results.map(nameOf).join("・");
  const words = search.trim().toLowerCase(),
    found = groups.filter((g) =>
      `${g.title} ${names(g)}`.toLowerCase().includes(words)
    );
  if (!groups.length)
    return (
      <div className="empty">
        <h2>測定がありません</h2>
        <button type="button" onClick={() => lab.open("測定")}>
          測定を始める
        </button>
      </div>
    );
  return (
    <Group
      title="測定"
      action={
        <button type="button" onClick={() => setEditing(!editing)}>
          {editing ? "完了" : "編集"}
        </button>
      }
    >
      {groups.length > 5 && (
        <div className="row">
          <input
            type="search"
            aria-label="測定を検索"
            placeholder="検索"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
      )}
      {found.slice(0, count).map((g) => (
        <div className="row entry" key={g.key}>
          <button
            type="button"
            onClick={() => {
              lab.select(g.results[0].id);
              lab.open("解析");
            }}
          >
            {g.title}
            <small>{names(g)}</small>
          </button>
          {editing && (
            <button
              type="button"
              className="destructive"
              aria-label={`${g.title}を削除`}
              onClick={() => setRemoving(g)}
            >
              削除
            </button>
          )}
        </div>
      ))}
      {!found.length && <p className="row quiet">見つかりません</p>}
      {found.length > count && (
        <ActionRow onClick={() => setCount(count + 20)}>さらに表示</ActionRow>
      )}
      {removing && (
        <Alert
          title={
            removing.results.length > 1
              ? `${removing.results.length}件の測定を削除しますか？`
              : "この測定を削除しますか？"
          }
          detail="録音も一緒に消えます。元には戻せません。"
          action="削除"
          destructive
          onAction={() =>
            lab.attempt(async () => {
              for (const r of removing.results) await removeResult(r);
              await lab.reload();
            })
          }
          onClose={() => setRemoving(undefined)}
        />
      )}
    </Group>
  );
}

const views = ["重ねる", "差"] as const;

function Comparison({
  lab,
  before,
  after,
}: {
  lab: Lab;
  before: AnalysisResult;
  after: AnalysisResult;
}) {
  const [view, setView] = useState<(typeof views)[number]>("重ねる"),
    [log, setLog] = useState({
      change: "",
      hypothesis: "",
      listeningNotes: "",
    });
  const a = useDetails(before),
    b = useDetails(after),
    { minHz, maxHz } = bandOf(before, after);
  const [old, now] = useMemo(
      () => [before, after].map((r) => smooth(r.response, 12)),
      [before, after]
    ),
    apart = useMemo(
      () => responseDistance(before.response, after.response),
      [before, after]
    ),
    conditions = useMemo(
      () => comparisonWarnings(before, after),
      [before, after]
    );
  return (
    <>
      <Segments
        label="比べ方"
        options={views}
        value={view}
        onChange={setView}
      />
      {view === "重ねる" ? (
        <ResponseChart
          minHz={minHz}
          maxHz={maxHz}
          shade={doubtful(after, minHz, maxHz)}
          curves={[
            { name: "変更前", points: old },
            { name: "変更後", points: now },
          ]}
        />
      ) : (
        <LineChart
          label="変更後から変更前を引いた差"
          units="縦 dB · 横 Hz"
          x={frequencyScale(minHz, maxHz)}
          y={{
            min: -15,
            max: 15,
            ticks: [-15, -10, -5, 0, 5, 10, 15],
          }}
          curves={[
            {
              name: "変更後 − 変更前",
              points: now.map((p) => [
                p.hz,
                p.db - (interpolate(old, p.hz) ?? Number.NaN),
              ]),
            },
          ]}
          read={(db) => `${db > 0 ? "+" : ""}${decibels(db)}`}
          readX={readHertz}
        />
      )}
      {apart ? (
        <>
          <Fact label="全体の高さの差">{decibels(-apart.offset)}</Fact>
          <Fact label="形の差（RMS）">{decibels(apart.shapeRMS)}</Fact>
        </>
      ) : (
        <p className="row quiet">重なる周波数の範囲がありません。</p>
      )}
      {a?.waterfall && b?.waterfall && (
        <Suspense fallback={<div className="stage" />}>
          <div className="pair">
            {[
              { title: "変更前", slices: a.waterfall },
              { title: "変更後", slices: b.waterfall },
            ].map((w, _, both) => (
              <WaterfallView
                key={w.title}
                {...w}
                top={Math.max(...both.map((x) => waterfallTop(x.slices)))}
              />
            ))}
          </div>
        </Suspense>
      )}
      {conditions.length > 0 && (
        <details>
          <summary>条件の違い（{conditions.length}）</summary>
          {conditions.map((c) => (
            <p className="row" key={c}>
              {c}
            </p>
          ))}
        </details>
      )}
      <details>
        <summary>記録に残す</summary>
        <TextRow
          label="変えたこと"
          value={log.change}
          placeholder="サブウーファーを席の後ろへ"
          onChange={(change) => setLog({ ...log, change })}
        />
        <TextRow
          label="ねらい"
          value={log.hypothesis}
          onChange={(hypothesis) => setLog({ ...log, hypothesis })}
        />
        <TextRow
          label="聴いた感想"
          value={log.listeningNotes}
          onChange={(listeningNotes) => setLog({ ...log, listeningNotes })}
        />
        <ActionRow
          disabled={!log.change.trim()}
          onClick={() =>
            lab.attempt(async () => {
              const e: Experiment = {
                ...log,
                id: crypto.randomUUID(),
                name: `${nameOf(after)} · ${log.change}`,
                beforeId: before.id,
                afterId: after.id,
                createdAt: new Date().toISOString(),
              };
              await putLocal("experiments", e.id, e);
              await lab.reload();
              setLog({ change: "", hypothesis: "", listeningNotes: "" });
            })
          }
        >
          保存
        </ActionRow>
      </details>
    </>
  );
}

/** Earlier measurements whose curve has the same shape. */
function Similar({
  lab,
  result,
  onPick,
}: {
  lab: Lab;
  result: AnalysisResult;
  onPick(id: string): void;
}) {
  const nearest = useMemo(
    () =>
      lab.results
        .filter((r) => r.id !== result.id && r.quality.level !== "invalid")
        .flatMap((r) => {
          const d = responseDistance(result.response, r.response);
          return d ? [{ r, shape: d.shapeRMS }] : [];
        })
        .sort((a, b) => a.shape - b.shape)
        .slice(0, 5),
    [lab.results, result]
  );
  if (nearest.length < 2) return null;
  return (
    <details className="alone">
      <summary>{nameOf(result)}と形が似ている測定</summary>
      {nearest.map(({ r, shape }) => (
        <button
          type="button"
          className="row link"
          key={r.id}
          onClick={() => onPick(r.id)}
        >
          <span>{describe(r)}</span>
          <span className="value">{decibels(shape)}</span>
        </button>
      ))}
    </details>
  );
}

function Log({ lab, onOpen }: { lab: Lab; onOpen(e: Experiment): void }) {
  const known = (id: string) => lab.results.some((r) => r.id === id);
  if (!lab.experiments.length) return null;
  return (
    <Group title="変更の記録">
      {lab.experiments
        .slice()
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        .map((e) => (
          <details key={e.id}>
            <summary>
              {e.name}
              <small>{formatTime(e.createdAt)}</small>
            </summary>
            {e.hypothesis && <p className="row">ねらい: {e.hypothesis}</p>}
            {e.listeningNotes && (
              <p className="row">聴いた感想: {e.listeningNotes}</p>
            )}
            {known(e.beforeId) && known(e.afterId) && (
              <ActionRow onClick={() => onOpen(e)}>前と後を比べる</ActionRow>
            )}
            <ActionRow
              destructive
              onClick={() =>
                lab.attempt(async () => {
                  await removeLocal("experiments", e.id);
                  await lab.reload();
                })
              }
            >
              この記録を削除
            </ActionRow>
          </details>
        ))}
    </Group>
  );
}

function Observations({ lab }: { lab: Lab }) {
  const { observations } = lab,
    [chosen, setChosen] = useState<string[]>([]);
  const picked = observations.filter((o) => chosen.includes(o.id)),
    shown = picked.length ? picked : observations.slice(0, 1);
  if (!shown.length) return null;
  return (
    <Group title="部屋の静かさ">
      <ResponseChart
        label="環境音のスペクトル"
        units="縦 dBFS/Hz · 横 Hz"
        curves={shown.map((o) => ({
          name: formatTime(o.createdAt),
          points: smooth(o.spectrum, 12),
        }))}
        shade={doubtful(shown[0], 20, 20000)}
        read={(db) => `${decibels(db)}FS/Hz`}
      />
      {observations.map((o) => (
        <button
          type="button"
          key={o.id}
          className="row"
          aria-pressed={shown.includes(o)}
          onClick={() =>
            setChosen(
              shown.includes(o)
                ? shown.filter((x) => x !== o).map((x) => x.id)
                : [...shown.map((x) => x.id), o.id].slice(-4)
            )
          }
        >
          <span>{formatTime(o.createdAt)}</span>
          <span className="value">
            {o.loudness
              ? `${o.loudness.a.toFixed(1)} dB(A) · ${ncText(o.loudness.nc)}`
              : `${fixed(o.rmsDBFS, 1)} dBFS`}
          </span>
        </button>
      ))}
      {shown.length === 1 && (
        <>
          <ActionRow
            onClick={() =>
              download(
                `ambient-${shown[0].createdAt.slice(0, 10)}.csv`,
                observationCSV(shown[0]),
                "text/csv"
              )
            }
          >
            スペクトルを書き出す（CSV）
          </ActionRow>
          <ActionRow
            destructive
            onClick={() =>
              lab.attempt(async () => {
                await removeLocal("observations", shown[0].id);
                await removeCapture(shown[0].localCaptureId);
                await lab.reload();
              })
            }
          >
            この録音を削除
          </ActionRow>
        </>
      )}
    </Group>
  );
}

/** Recordings that no result came out of: stopped, or not analysed. */
function Recordings({ lab }: { lab: Lab }) {
  const used = new Set([
    ...lab.results.map((r) => r.localCaptureId),
    ...lab.observations.map((o) => o.localCaptureId),
  ]);
  const left = lab.captures.filter(
    (c) => !used.has(c.id) && c.status !== "recording"
  );
  if (!left.length || lab.job === "測定") return null;
  return (
    <Group title="結果のない録音">
      {left.map((c) => (
        <details key={c.id}>
          <summary>
            {c.purpose === "ambient"
              ? "環境音"
              : speakerName(c.context.speakerId)}{" "}
            · {formatTime(c.createdAt)}
            <small>
              {(c.frames / c.sampleRate).toFixed(1)} 秒
              {c.reason && ` · ${c.reason}`}
            </small>
          </summary>
          <ActionRow
            onClick={() =>
              lab.attempt(async () =>
                download(
                  `recording-${c.createdAt.slice(0, 10)}.wav`,
                  await captureWav(c)
                )
              )
            }
          >
            録音を書き出す（WAV）
          </ActionRow>
          {c.purpose !== "ambient" && c.status !== "interrupted" && (
            <ActionRow
              disabled={lab.job !== null}
              onClick={() =>
                lab.start("解析", async (signal) => {
                  const result = await analyzeLocalCapture(c, signal);
                  await saveResult(result);
                  await lab.reload();
                  lab.select(result.id);
                  lab.open("解析");
                })
              }
            >
              解析し直す
            </ActionRow>
          )}
          <ActionRow
            destructive
            onClick={() =>
              lab.attempt(async () => {
                await removeCapture(c.id);
                await lab.reload();
              })
            }
          >
            削除
          </ActionRow>
        </details>
      ))}
    </Group>
  );
}

function Backup({ lab }: { lab: Lab }) {
  return (
    <Group
      title="バックアップ"
      note="測定はこのiPhoneの中だけに保存されています。"
    >
      <ActionRow onClick={() => lab.attempt(() => exportBackup(false))}>
        測定結果を書き出す
      </ActionRow>
      <ActionRow onClick={() => lab.attempt(() => exportBackup(true))}>
        録音も含めて書き出す
      </ActionRow>
      <FileRow
        accept=".zip"
        onFile={(file) =>
          lab.attempt(async () => {
            const saved = await restoreBackup(file);
            await lab.reload();
            // A new iPhone also gets the room back. One that has been set up already keeps its own.
            if (
              saved &&
              JSON.stringify(lab.context) === JSON.stringify(initialContext())
            )
              lab.setContext(restoredContext(saved));
          })
        }
      >
        バックアップから読み込む
      </FileRow>
    </Group>
  );
}
