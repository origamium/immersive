import {
  Fragment,
  type PointerEvent,
  type ReactNode,
  useId,
  useState,
} from "react";
import type { Spectrogram } from "./metrics";
import type { ResponsePoint } from "./types";
import { fixed, useLight, useWidth } from "./ui";

const seriesColors = [1, 2, 3, 4].map((n) => `var(--series-${n})`);
/** From quiet to loud, away from the background. */
const ramps = {
  dark: ["#10243c", "#0a84ff", "#d9ecff"],
  light: ["#dcebff", "#2f86ee", "#08244d"],
};
export const useRamp = () => ramps[useLight() ? "light" : "dark"];

export interface Curve {
  name: string;
  points: (readonly [x: number, y: number])[];
  /** Something to compare with, such as a target or the noise floor: grey, and dashed if `quiet` says so. */
  quiet?: "solid" | "dashed";
  /** Stays visible beneath a curve that runs along it. */
  wide?: boolean;
  /** Drawn as bars that are this fraction of an octave wide. */
  bars?: number;
}
export interface Scale {
  min: number;
  max: number;
  log?: boolean;
  ticks: number[];
  format?(value: number): string;
}
export interface Marker {
  x: number;
  label: string;
  strong?: boolean;
}

const LEFT = 38,
  RIGHT = 10,
  TOP = 12,
  BOTTOM = 24;

const plain = (value: number) => String(value).replace("-", "−");
const place = (s: Scale, value: number) =>
  s.log
    ? Math.log(value / s.min) / Math.log(s.max / s.min)
    : (value - s.min) / (s.max - s.min);
const unplace = (s: Scale, share: number) =>
  s.log ? s.min * (s.max / s.min) ** share : s.min + share * (s.max - s.min);

/** The point nearest to `x` in a list that is sorted by x. */
function nearest(points: Curve["points"], x: number) {
  let low = 0,
    high = points.length - 1;
  while (high - low > 1) {
    const mid = (low + high) >> 1;
    if (points[mid][0] <= x) low = mid;
    else high = mid;
  }
  const [a, b] = [points[low], points[high]];
  return a && b && x - a[0] > b[0] - x ? b : a;
}

/** One vertical axis, any number of curves. Touching it reads the values off. */
export function LineChart({
  label,
  units,
  curves,
  x,
  y,
  read = (value) => String(value),
  readX = read,
  markers = [],
  shade = [],
  height = 240,
}: {
  label: string;
  /** What the numbers at the axes mean. */
  units: string;
  curves: Curve[];
  x: Scale;
  y: Scale;
  /** Puts a value with its unit into words. */
  read?(value: number): string;
  readX?(value: number): string;
  markers?: Marker[];
  /** Ranges in which the values cannot be trusted. */
  shade?: [from: number, to: number][];
  height?: number;
}) {
  const [frame, width] = useWidth(),
    [at, setAt] = useState<number>(),
    clip = useId();
  const plot = Math.max(1, width - LEFT - RIGHT),
    drop = height - TOP - BOTTOM;
  const px = (value: number) => LEFT + place(x, value) * plot,
    py = (value: number) => TOP + (1 - place(y, value)) * drop;
  let hue = 0;
  const drawn = curves.map((c) => ({
    ...c,
    color: c.quiet ? "var(--quiet)" : seriesColors[hue++ % seriesColors.length],
  }));
  const path = ({ points, bars }: Curve) => {
    if (bars) {
      const half = 2 ** (0.5 / bars),
        floor = py(y.min).toFixed(1);
      return points
        .map(([a, b]) => {
          const [left, right] = [px(a / half) + 0.5, px(a * half) - 0.5];
          return `M${left.toFixed(1)},${floor}V${py(Math.max(y.min, b)).toFixed(1)}H${right.toFixed(1)}V${floor}Z`;
        })
        .join("");
    }
    let pen = "M";
    return points
      .map(([a, b]) => {
        if (!Number.isFinite(b)) {
          pen = "M";
          return "";
        }
        const step = `${pen}${px(a).toFixed(1)},${py(b).toFixed(1)}`;
        pen = "L";
        return step;
      })
      .join("");
  };
  const point = (e: PointerEvent) => {
    const box = e.currentTarget.getBoundingClientRect(),
      share = (e.clientX - box.left - LEFT) / plot;
    setAt(unplace(x, Math.min(1, Math.max(0, share))));
  };
  return (
    <figure className="chart" ref={frame}>
      {width > 0 && (
        <svg
          width={width}
          height={height}
          role="img"
          aria-label={label}
          onPointerDown={point}
          onPointerMove={point}
          onPointerLeave={(e) => {
            if (e.pointerType === "mouse") setAt(undefined);
          }}
        >
          <clipPath id={clip}>
            <rect x={LEFT} y={TOP} width={plot} height={drop} />
          </clipPath>
          {shade.map(([from, to]) => (
            <rect
              key={from}
              className="shade"
              x={px(from)}
              y={TOP}
              width={Math.max(0, px(to) - px(from))}
              height={drop}
            />
          ))}
          {x.ticks.map((tick) => (
            <g key={tick}>
              <line x1={px(tick)} x2={px(tick)} y1={TOP} y2={TOP + drop} />
              <text x={px(tick)} y={height - 7} textAnchor="middle">
                {(x.format ?? plain)(tick)}
              </text>
            </g>
          ))}
          {y.ticks.map((tick) => (
            <g key={tick}>
              <line x1={LEFT} x2={LEFT + plot} y1={py(tick)} y2={py(tick)} />
              <text x={LEFT - 6} y={py(tick) + 4} textAnchor="end">
                {(y.format ?? plain)(tick)}
              </text>
            </g>
          ))}
          <g clipPath={`url(#${clip})`}>
            {markers.map((m) => (
              <line
                key={`${m.label}${m.x}`}
                className={m.strong ? "marker strong" : "marker"}
                x1={px(m.x)}
                x2={px(m.x)}
                y1={TOP}
                y2={TOP + drop}
              />
            ))}
            {drawn.map((c) => (
              <Fragment key={c.name}>
                <path
                  d={path(c)}
                  fill={c.bars ? c.color : "none"}
                  stroke={c.bars ? "none" : c.color}
                  strokeWidth={c.wide ? 5 : c.quiet ? 1.25 : 2}
                  strokeDasharray={c.quiet === "dashed" ? "4 4" : undefined}
                  strokeLinejoin="round"
                />
                {/* Few values are shown one by one; one without neighbours has no line. */}
                {!c.bars &&
                  !c.quiet &&
                  c.points.length <= 20 &&
                  c.points.map(
                    ([a, b]) =>
                      Number.isFinite(b) && (
                        <circle
                          key={a}
                          cx={px(a)}
                          cy={py(b)}
                          r={5}
                          fill={c.color}
                        />
                      )
                  )}
              </Fragment>
            ))}
            {at !== undefined && (
              <line
                className="cursor"
                x1={px(at)}
                x2={px(at)}
                y1={TOP}
                y2={TOP + drop}
              />
            )}
          </g>
        </svg>
      )}
      <figcaption>
        {at === undefined ? (
          <span className="units">{units}</span>
        ) : (
          <strong>{readX(at)}</strong>
        )}
        {(drawn.length > 1 || at !== undefined) &&
          drawn.map((c) => {
            const found = at !== undefined && nearest(c.points, at);
            return (
              <span key={c.name}>
                <i style={{ background: c.color }} />
                {drawn.length > 1 && c.name}
                {found && Number.isFinite(found[1]) && <b>{read(found[1])}</b>}
              </span>
            );
          })}
      </figcaption>
    </figure>
  );
}

const decades = [20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000];
export const hertz = (hz: number) =>
  hz >= 1000 ? `${Number((hz / 1000).toFixed(2))}k` : String(Math.round(hz));
export const readHertz = (hz: number) =>
  hz >= 1000
    ? `${(hz / 1000).toFixed(2)} kHz`
    : `${hz.toFixed(hz < 200 ? 1 : 0)} Hz`;
export const decibels = (db: number) => `${fixed(db, 1)} dB`;

export function frequencyScale(min: number, max: number): Scale {
  const ticks = [...decades, ...(max <= 500 ? [30, 300] : [])].filter(
    (hz) => hz >= min * 0.99 && hz <= max * 1.01
  );
  return { min, max, log: true, ticks, format: hertz };
}
/** Round limits that show the top of the curves and at most `span` below it. */
export function levelScale(values: number[], span = 60): Scale {
  const finite = values.filter(Number.isFinite);
  let top = -Infinity,
    low = Infinity;
  for (const v of finite) {
    top = Math.max(top, v);
    low = Math.min(low, v);
  }
  if (!finite.length) [top, low] = [0, -40];
  const max = Math.ceil((top + 2) / 10) * 10,
    min = Math.min(max - 30, Math.max(max - span, Math.floor(low / 10) * 10));
  return {
    min,
    max,
    ticks: Array.from({ length: (max - min) / 10 + 1 }, (_, i) => min + i * 10),
  };
}

export interface ResponseCurve extends Omit<Curve, "points"> {
  points: ResponsePoint[];
}
/** Levels over frequency. */
export function ResponseChart({
  curves,
  label = "周波数応答",
  units = "縦 dB · 横 Hz",
  minHz = 20,
  maxHz = 20000,
  span,
  ...rest
}: {
  curves: ResponseCurve[];
  label?: string;
  units?: string;
  minHz?: number;
  maxHz?: number;
  span?: number;
} & Pick<
  Parameters<typeof LineChart>[0],
  "markers" | "shade" | "read" | "height"
>) {
  const drawn = curves.map((c) => ({
    ...c,
    points: c.points
      .filter((p) => p.hz >= minHz && p.hz <= maxHz)
      .map((p) => [p.hz, p.db] as const),
  }));
  const main = drawn.filter((c) => !c.quiet),
    y = levelScale(
      (main.length ? main : drawn).flatMap((c) => c.points.map((p) => p[1])),
      span
    );
  return (
    <LineChart
      label={label}
      units={units}
      // A noise floor far below the picture needs no mention.
      curves={drawn.filter((c) => c.points.some((p) => p[1] > y.min))}
      x={frequencyScale(minHz, maxHz)}
      y={y}
      read={decibels}
      readX={readHertz}
      {...rest}
    />
  );
}

/** Level over time and frequency. */
export function SpectrogramChart({
  data,
  note,
}: {
  data: Spectrogram;
  note?: ReactNode;
}) {
  const [frame, width] = useWidth(),
    [at, setAt] = useState<[column: number, row: number]>();
  const { hz, seconds, levels } = data,
    columns = seconds.length,
    rows = hz.length,
    height = 260;
  let top = -Infinity;
  for (const level of levels) top = Math.max(top, level);
  const RANGE = 50,
    channels = useRamp().map((hex) =>
      [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16))
    );
  const draw = (canvas: HTMLCanvasElement | null) => {
    const context = canvas?.getContext("2d");
    if (!context) return;
    const image = context.createImageData(columns, rows);
    for (let row = 0; row < rows; row++)
      for (let column = 0; column < columns; column++) {
        const level = levels[row * columns + column],
          share = Math.min(1, Math.max(0, (level - top + RANGE) / RANGE)) * 2,
          from = share < 1 ? 0 : 1;
        // The lowest frequency is at the bottom.
        const i = ((rows - 1 - row) * columns + column) * 4;
        for (let c = 0; c < 3; c++)
          image.data[i + c] =
            channels[from][c] +
            (channels[from + 1][c] - channels[from][c]) * (share - from);
        image.data[i + 3] = 255;
      }
    context.putImageData(image, 0, 0);
  };
  const plot = Math.max(1, width - LEFT - RIGHT),
    drop = height - TOP - BOTTOM,
    y = frequencyScale(hz[0], hz[rows - 1]),
    [start, end] = [seconds[0], seconds[columns - 1]];
  const point = (e: PointerEvent) => {
    const box = e.currentTarget.getBoundingClientRect(),
      share = (value: number, size: number) =>
        Math.min(0.999, Math.max(0, value / size));
    setAt([
      Math.floor(share(e.clientX - box.left - LEFT, plot) * columns),
      Math.floor((1 - share(e.clientY - box.top - TOP, drop)) * rows * 0.999),
    ]);
  };
  return (
    <figure className="chart" ref={frame}>
      <div
        className="spectrogram"
        style={{ height }}
        onPointerDown={point}
        onPointerMove={point}
        onPointerLeave={(e) => {
          if (e.pointerType === "mouse") setAt(undefined);
        }}
      >
        <canvas
          key={hz.length}
          ref={draw}
          width={columns}
          height={rows}
          role="img"
          aria-label="時間と周波数ごとのレベル"
          style={{ left: LEFT, top: TOP, width: plot, height: drop }}
        />
        {width > 0 && (
          <svg width={width} height={height} aria-hidden="true">
            {[0, 0.1, 0.2, 0.3, 0.4, 0.5].map((t) => (
              <text
                key={t}
                x={LEFT + ((t - start) / (end - start)) * plot}
                y={height - 7}
                textAnchor="middle"
              >
                {t * 1000}
              </text>
            ))}
            {y.ticks.map((tick) => (
              <text
                key={tick}
                x={LEFT - 6}
                y={TOP + (1 - place(y, tick)) * drop + 4}
                textAnchor="end"
              >
                {hertz(tick)}
              </text>
            ))}
          </svg>
        )}
      </div>
      <figcaption>
        {at ? (
          <strong>
            {(seconds[at[0]] * 1000).toFixed(0)} ms · {readHertz(hz[at[1]])} ·{" "}
            {decibels(levels[at[1] * columns + at[0]] - top)}
          </strong>
        ) : (
          note
        )}
      </figcaption>
    </figure>
  );
}
