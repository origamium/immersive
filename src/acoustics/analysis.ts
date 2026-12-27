import { isSM58 } from "./microphones";
import { receiverChanges } from "./receiver";
import type { AnalysisResult, Point3, ResponsePoint, RoomModel } from "./types";

export function parseResponse(text: string): ResponsePoint[] {
  const points: ResponsePoint[] = [];
  for (const [index, line] of text.split(/\r?\n/).entries()) {
    const trimmed = line.trim();
    if (
      !trimmed ||
      /^[*#;"%]/.test(trimmed) ||
      /^(frequency|freq|hz)/i.test(trimmed)
    )
      continue;
    const values = trimmed.split(/[\s,\t]+/).map(Number);
    if (
      values.length < 2 ||
      !Number.isFinite(values[0]) ||
      !Number.isFinite(values[1]) ||
      values[0] <= 0 ||
      values[0] > 192000 ||
      Math.abs(values[1]) > 300
    )
      throw new Error(
        `${index + 1}行目: 周波数[Hz]とレベル[dB]を確認してください。`
      );
    if (values[2] !== undefined && !Number.isFinite(values[2]))
      throw new Error(`${index + 1}行目: 位相が不正です。`);
    points.push({
      hz: values[0],
      db: values[1],
      ...(values[2] !== undefined ? { phase: values[2] } : {}),
    });
  }
  points.sort((a, b) => a.hz - b.hz);
  if (points.length < 3) throw new Error("3点以上の周波数応答が必要です。");
  if (points.length > 100000)
    throw new Error("応答は100,000点以下にしてください。");
  if (points.some((p, i) => i > 0 && p.hz === points[i - 1].hz))
    throw new Error("同じ周波数が重複しています。");
  return points;
}
export function interpolate(
  points: ResponsePoint[],
  hz: number
): number | null {
  if (!points.length || hz < points[0].hz || hz > points[points.length - 1].hz)
    return null;
  let low = 0,
    high = points.length - 1;
  while (high - low > 1) {
    const mid = (low + high) >> 1;
    if (points[mid].hz <= hz) low = mid;
    else high = mid;
  }
  if (low === high) return points[low].db;
  const ratio =
    Math.log(hz / points[low].hz) / Math.log(points[high].hz / points[low].hz);
  return points[low].db + ratio * (points[high].db - points[low].db);
}
export function smooth(
  points: ResponsePoint[],
  octaveFraction: number
): ResponsePoint[] {
  if (!octaveFraction) return points;
  return points.map((p) => {
    let energy = 0,
      count = 0;
    for (let i = -4; i <= 4; i++) {
      const db = interpolate(points, p.hz * 2 ** (i / (8 * octaveFraction)));
      if (db !== null) {
        energy += 10 ** (db / 10);
        count++;
      }
    }
    return { ...p, db: count ? 10 * Math.log10(energy / count) : p.db };
  });
}
export function roomModes(room: RoomModel) {
  const c = soundSpeed(room.temperature);
  const modes: { hz: number; indices: string; kind: string }[] = [];
  if (
    [room.width, room.depth, room.height].some(
      (x) => !Number.isFinite(x) || x <= 0
    )
  )
    return modes;
  for (let x = 0; x <= 8; x++)
    for (let y = 0; y <= 8; y++)
      for (let z = 0; z <= 8; z++) {
        const axes = Number(x > 0) + Number(y > 0) + Number(z > 0);
        if (!axes) continue;
        const hz =
          (c / 2) *
          Math.sqrt(
            (x / room.width) ** 2 +
              (y / room.depth) ** 2 +
              (z / room.height) ** 2
          );
        if (hz <= 300)
          modes.push({
            hz,
            indices: `${x},${y},${z}`,
            kind: ["", "軸", "接線", "斜め"][axes],
          });
      }
  return modes.sort((a, b) => a.hz - b.hz);
}
/** The loudest level in a waterfall. */
export const waterfallTop = (
  slices: NonNullable<AnalysisResult["waterfall"]>
) => Math.max(-100, ...slices.flatMap((s) => s.response.map((p) => p.db)));
export const listenerDistance = (room: RoomModel, position: Point3) =>
  Math.hypot(...position.map((n, i) => n - room.listener[i]));
/** A subwoofer behind the seat and within 1 m of it on the floor plan. */
export function subBehindSeat(room: RoomModel) {
  const sub = room.speakers.find((s) => s.id === "LFE");
  if (!sub) return false;
  const x = sub.position[0] - room.listener[0],
    z = sub.position[2] - room.listener[2];
  return z > 0 && Math.hypot(x, z) < 1;
}
/** A subwoofer in front of a vocal microphone without calibration: the roll-off of the microphone would pass for one of the subwoofer. */
export const losesBass = ({ context }: AnalysisResult) =>
  context.speakerId === "LFE" && isSM58(context) && !context.calibration;
/** What was different between two measurements, in words. */
export function comparisonWarnings(
  a: AnalysisResult,
  b: AnalysisResult
): string[] {
  const list: string[] = [];
  const differ = (name: string, x: unknown, y: unknown) => {
    if (JSON.stringify(x ?? null) === JSON.stringify(y ?? null)) return;
    const plain = [x, y].every(
      (v) => typeof v === "string" || typeof v === "number"
    );
    list.push(plain ? `${name}: ${x} → ${y}` : `${name}が違います`);
  };
  const [p, q] = [a.context, b.context];
  differ("スピーカー", p.speakerId, q.speakerId);
  differ("信号の形式", p.format, q.format);
  differ("再生機器", p.player, q.player);
  differ("マイク", p.microphone, q.microphone);
  differ("マイクの入力", p.input, q.input);
  differ("入力ゲイン", p.inputGain, q.inputGain);
  differ("マイクの向き", p.orientation, q.orientation);
  differ("マイクの校正ファイル", p.calibration?.name, q.calibration?.name);
  differ("測定位置", p.position, q.position);
  // Bass management sends other channels to the subwoofer, so its position always matters.
  for (const id of new Set(["LFE", p.speakerId])) {
    const at = (r: AnalysisResult) =>
      r.context.room.speakers.find((s) => s.id === id)?.position;
    differ(`${id === "LFE" ? "サブウーファー" : id}の位置`, at(a), at(b));
  }
  const [heard, now] = [p.receiver?.playing, q.receiver?.playing];
  if (!!p.receiver?.setup !== !!q.receiver?.setup)
    list.push("AVアンプの設定は片方の測定にしか記録がありません");
  if (heard && now) list.push(...receiverChanges(heard, now));
  const [before, after] = [p.receiver?.setup, q.receiver?.setup];
  if (before && after) {
    for (const name of Object.keys(before.settings))
      if (name in after.settings)
        differ(name, before.settings[name], after.settings[name]);
    for (const [name, speaker] of Object.entries(before.speakers)) {
      const other = after.speakers[name];
      if (!other) continue;
      differ(`${name}の距離`, speaker.distance, other.distance);
      differ(`${name}のレベル`, speaker.level, other.level);
      differ(`${name}のクロスオーバー`, speaker.crossover, other.crossover);
    }
  }
  if (a.quality.level === "invalid" || b.quality.level === "invalid")
    list.push("使えない品質の測定を含みます");
  return list;
}
export function responseDistance(a: ResponsePoint[], b: ResponsePoint[]) {
  const diffs: number[] = [];
  for (let f = 20; f <= 20000; f *= 2 ** (1 / 12)) {
    const av = interpolate(a, f),
      bv = interpolate(b, f);
    if (av !== null && bv !== null) diffs.push(av - bv);
  }
  if (diffs.length < 12) return null;
  const offset = diffs.reduce((s, x) => s + x, 0) / diffs.length;
  return {
    rms: Math.sqrt(diffs.reduce((s, x) => s + x * x, 0) / diffs.length),
    shapeRMS: Math.sqrt(
      diffs.reduce((s, x) => s + (x - offset) ** 2, 0) / diffs.length
    ),
    offset,
  };
}
/** The band that results cover, for the axis of their charts. */
export const bandOf = (...results: AnalysisResult[]) => {
  const covers = results.flatMap((r) => r.response.at(-1)?.hz ?? []);
  return Math.max(...covers) <= 500
    ? { minHz: 15, maxHz: 500 }
    : { minHz: 20, maxHz: 20000 };
};
/** Mean level of a response within a band; every point of its logarithmic grid counts the same. */
export function bandLevel(points: ResponsePoint[], from: number, to: number) {
  const inside = points.filter((p) => p.hz >= from && p.hz <= to);
  return inside.length
    ? 10 *
        Math.log10(
          inside.reduce((sum, p) => sum + 10 ** (p.db / 10), 0) / inside.length
        )
    : null;
}

/** Mean of the sound power at several places, on the frequencies of the first response. */
export function averageResponse(responses: ResponsePoint[][]): ResponsePoint[] {
  return responses[0].flatMap(({ hz }) => {
    const values = responses.map((r) => interpolate(r, hz));
    return values.includes(null)
      ? []
      : [
          {
            hz,
            db:
              10 *
              Math.log10(
                values.reduce<number>(
                  (sum, v) => sum + 10 ** ((v ?? 0) / 10),
                  0
                ) / values.length
              ),
          },
        ];
  });
}

/** The band whose level the target and the bass peaks are measured from. Null for a spectrum of whatever was playing. */
export function levelBand({
  source,
  context,
  response,
}: AnalysisResult): [number, number] | null {
  if (source === "noise-average" && !context.player) return null;
  // A subwoofer plays nothing higher up.
  return context.speakerId === "LFE" || (response.at(-1)?.hz ?? 0) < 2000
    ? [30, 80]
    : [200, 2000];
}

/** The target curve at the level of the response: only its shape was wished for. */
export function fittedTarget(result: AnalysisResult): ResponsePoint[] {
  const { target } = result.context.profile,
    [from, to] = levelBand(result) ?? [1, 0];
  const gaps = result.response.flatMap((p) => {
    const wanted =
      p.hz >= from && p.hz <= to ? interpolate(target, p.hz) : null;
    return wanted === null ? [] : [p.db - wanted];
  });
  if (!gaps.length) return [];
  const offset = gaps.reduce((a, b) => a + b, 0) / gaps.length;
  return target.map((p) => ({ hz: p.hz, db: p.db + offset }));
}

/** Parametric cuts for the bass peaks that rise above the target, or above the level of `levelBand`. */
export function eqSuggestions(result: AnalysisResult) {
  const target = fittedTarget(result),
    band = levelBand(result),
    mid = band && bandLevel(result.response, ...band);
  if (result.quality.level === "invalid" || mid === null || losesBass(result))
    return [];
  const points = smooth(result.response, 12),
    from = isSM58(result.context) ? 50 : 20;
  const peaks: { hz: number; gainDB: number; q: number }[] = [];
  for (let i = 1; i < points.length - 1; i++) {
    const p = points[i],
      wanted = target.length ? interpolate(target, p.hz) : mid;
    if (
      p.hz < from ||
      // Higher up, peaks come from reflections and are gone a hand's breadth away.
      p.hz > 200 ||
      wanted === null ||
      p.db - wanted < 3 ||
      p.db <= points[i - 1].db ||
      p.db <= points[i + 1].db
    )
      continue;
    let left = i,
      right = i;
    while (left > 0 && points[left].db > p.db - 3) left--;
    while (right < points.length - 1 && points[right].db > p.db - 3) right++;
    peaks.push({
      hz: p.hz,
      gainDB: -Math.min(9, p.db - wanted),
      q: Math.min(
        10,
        Math.max(0.5, p.hz / Math.max(1, points[right].hz - points[left].hz))
      ),
    });
  }
  const selected: typeof peaks = [];
  for (const p of peaks.sort((a, b) => a.gainDB - b.gainDB))
    if (
      selected.length < 6 &&
      !selected.some((s) => Math.abs(Math.log2(s.hz / p.hz)) < 1 / 6)
    )
      selected.push(p);
  return selected.sort((a, b) => a.hz - b.hz);
}

export interface Bounce {
  surface: string;
  /** How much later than the direct sound. */
  seconds: number;
  /** Where on the surface, in words. */
  place: string;
}

export const soundSpeed = (temperature: number) => 331.3 + 0.606 * temperature;

/** The first reflection from each surface of the room (mirror images of the loudspeaker). */
export function firstReflections(
  room: RoomModel,
  speaker: Point3,
  microphone: Point3
): Bounce[] {
  const [w, h, d] = [room.width, room.height, room.depth],
    m = (x: number) => `${Math.max(0, x).toFixed(1)} m`;
  const surfaces: [name: string, axis: 0 | 1 | 2, plane: number][] = [
    ["左の壁", 0, -w / 2],
    ["右の壁", 0, w / 2],
    ["前の壁", 2, -d / 2],
    ["後ろの壁", 2, d / 2],
    ["床", 1, 0],
    ["天井", 1, h],
  ];
  const distance = (a: Point3) =>
    Math.hypot(...a.map((x, i) => x - microphone[i]));
  return surfaces.map(([surface, axis, plane]) => {
    const image = [...speaker] as Point3;
    image[axis] = 2 * plane - speaker[axis];
    const share = (plane - image[axis]) / (microphone[axis] - image[axis] || 1),
      [x, y, z] = image.map((v, i) => v + (microphone[i] - v) * share);
    return {
      surface,
      seconds:
        (distance(image) - distance(speaker)) / soundSpeed(room.temperature),
      place: [
        axis !== 2 && `前の壁から${m(z + d / 2)}`,
        axis !== 0 && `左の壁から${m(x + w / 2)}`,
        axis !== 1 && `床から${m(y)}`,
      ]
        .filter(Boolean)
        .join("、"),
    };
  });
}
export function repeatability(results: AnalysisResult[]) {
  if (results.length < 2) return [];
  const points: { hz: number; mean: number; sd: number; n: number }[] = [];
  for (let hz = 20; hz <= 20000; hz *= 2 ** (1 / 12)) {
    const values = results
      .map((r) => interpolate(r.response, hz))
      .filter((v): v is number => v !== null);
    if (values.length !== results.length) continue;
    const mean = values.reduce((a, b) => a + b, 0) / values.length;
    points.push({
      hz,
      mean,
      sd: Math.sqrt(
        values.reduce((s, v) => s + (v - mean) ** 2, 0) / (values.length - 1)
      ),
      n: values.length,
    });
  }
  return points;
}
