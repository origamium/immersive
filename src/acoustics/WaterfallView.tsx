import { Html, OrbitControls } from "@react-three/drei";
import { Canvas, type ThreeEvent, useThree } from "@react-three/fiber";
import { type ReactNode, useLayoutEffect, useMemo, useState } from "react";
import {
  BufferGeometry,
  Color,
  DoubleSide,
  Float32BufferAttribute,
  Vector3,
  type Vector3Tuple,
} from "three";
import { waterfallTop } from "./analysis";
import { decibels, ramp } from "./Charts";
import type { AnalysisResult } from "./types";

const MIN_HZ = 20,
  MAX_HZ = 300,
  RANGE_DB = 60;
const WIDTH = 2.6,
  HEIGHT = 1.4,
  DEPTH = 2;
const CENTRE = new Vector3(-0.1, 0.35, 0);
const shades = ramp.map((c) => new Color(c));
const xOf = (hz: number) =>
  (Math.log(hz / MIN_HZ) / Math.log(MAX_HZ / MIN_HZ) - 0.5) * WIDTH;

function Label({
  position,
  children,
}: {
  position: Vector3Tuple;
  children: ReactNode;
}) {
  return (
    <Html
      position={position}
      center
      zIndexRange={[1, 0]}
      style={{ pointerEvents: "none" }}
    >
      <span className="axis-label">{children}</span>
    </Html>
  );
}

/** Keeps the whole plot in view on a narrow phone as well as on a wide screen. */
function Fit() {
  const camera = useThree((s) => s.camera),
    aspect = useThree((s) => s.size.width / s.size.height),
    invalidate = useThree((s) => s.invalidate);
  useLayoutEffect(() => {
    camera.position
      .sub(CENTRE)
      .setLength(Math.max(4.6, 6.3 / aspect))
      .add(CENTRE);
    invalidate();
  }, [camera, aspect, invalidate]);
  return null;
}

/** Low-frequency decay in 3D: frequency across, time towards the viewer, level upwards. */
export default function WaterfallView({
  slices,
  top = waterfallTop(slices),
  title,
}: {
  slices: NonNullable<AnalysisResult["waterfall"]>;
  /** Level drawn at full height. Pass the same value to compare two measurements. */
  top?: number;
  title?: string;
}) {
  const rows = useMemo(
    () =>
      slices.map((s) =>
        s.response.filter((p) => p.hz >= MIN_HZ && p.hz <= MAX_HZ)
      ),
    [slices]
  );
  const columns = Math.min(...rows.map((r) => r.length));
  const end = slices.at(-1)?.seconds || 1;
  const { surface, ridges, loudest } = useMemo(() => {
    const position: number[] = [],
      color: number[] = [],
      faces: number[] = [],
      lines: number[] = [];
    let loudest = { row: 0, column: 0 };
    rows.forEach((row, r) => {
      for (let c = 0; c < columns; c++) {
        const level = Math.min(
          1,
          Math.max(0, (row[c].db - top + RANGE_DB) / RANGE_DB)
        );
        position.push(
          xOf(row[c].hz),
          level * HEIGHT,
          (slices[r].seconds / end - 0.5) * DEPTH
        );
        const shade = new Color().lerpColors(
          shades[level < 0.5 ? 0 : 1],
          shades[level < 0.5 ? 1 : 2],
          level < 0.5 ? level * 2 : level * 2 - 1
        );
        color.push(shade.r, shade.g, shade.b);
        if (row[c].db > rows[loudest.row][loudest.column].db)
          loudest = { row: r, column: c };
        const i = r * columns + c;
        if (c) lines.push(i - 1, i);
        if (c && r)
          faces.push(
            i - columns - 1,
            i - 1,
            i - columns,
            i - columns,
            i - 1,
            i
          );
      }
    });
    const points = new Float32BufferAttribute(position, 3);
    const surface = new BufferGeometry()
      .setAttribute("position", points)
      .setAttribute("color", new Float32BufferAttribute(color, 3))
      .setIndex(faces);
    const ridges = new BufferGeometry()
      .setAttribute("position", points)
      .setIndex(lines);
    return { surface, ridges, loudest };
  }, [rows, columns, slices, end, top]);
  const [picked, setPicked] = useState<{ row: number; column: number }>();
  const spot =
    picked && rows[picked.row]?.[picked.column] && picked.column < columns
      ? picked
      : loudest;
  const point = rows[spot.row]?.[spot.column];
  if (!point || columns < 2 || rows.length < 2) return null;
  const pick = (e: ThreeEvent<PointerEvent>) => {
    e.stopPropagation();
    const nearest = (share: number, count: number) =>
      Math.min(count - 1, Math.max(0, Math.round(share * (count - 1))));
    const right = xOf(rows[0][columns - 1].hz);
    setPicked({
      column: nearest((e.point.x + WIDTH / 2) / (right + WIDTH / 2), columns),
      row: nearest(e.point.z / DEPTH + 0.5, rows.length),
    });
  };
  const peak = rows[loudest.row][loudest.column];
  const front = DEPTH / 2,
    side = WIDTH / 2;
  return (
    <figure className="chart">
      {title && <h3>{title}</h3>}
      <div
        className="stage"
        role="img"
        aria-label={`${title ?? "低域の減衰"}の3D表示。${MIN_HZ}〜${MAX_HZ} Hz、0〜${(end * 1000).toFixed(0)} ms。最大は${peak.hz.toFixed(0)} Hz`}
      >
        <Canvas
          flat
          camera={{ position: [2.2, 2.8, 4], fov: 38 }}
          frameloop="demand"
        >
          <Fit />
          <mesh geometry={surface} onPointerDown={pick} onPointerMove={pick}>
            <meshBasicMaterial
              vertexColors
              side={DoubleSide}
              polygonOffset
              polygonOffsetFactor={1}
              polygonOffsetUnits={1}
            />
          </mesh>
          <lineSegments geometry={ridges}>
            <lineBasicMaterial color="#ffffff" transparent opacity={0.3} />
          </lineSegments>
          <gridHelper
            args={[1, 1, "#48484a", "#48484a"]}
            scale={[WIDTH, 1, DEPTH]}
          />
          <mesh
            position={[
              xOf(point.hz),
              surface
                .getAttribute("position")
                .getY(spot.row * columns + spot.column),
              (slices[spot.row].seconds / end - 0.5) * DEPTH,
            ]}
          >
            <sphereGeometry args={[0.035, 16, 16]} />
            <meshBasicMaterial color="#ffffff" />
          </mesh>
          {[20, 30, 50, 100, 200, 300].map((hz) => (
            <Label key={hz} position={[xOf(hz), 0, front + 0.16]}>
              {hz}
              {hz === 100 && " Hz"}
            </Label>
          ))}
          {[0, end / 2, end].map((t) => (
            <Label
              key={t}
              position={[side + 0.2, 0, (t / end - 0.5) * DEPTH * 0.9]}
            >
              {(t * 1000).toFixed(0)}
              {t === end / 2 && " ms"}
            </Label>
          ))}
          {[0, 20, 40].map((down) => (
            <Label
              key={down}
              position={[-side - 0.2, (1 - down / RANGE_DB) * HEIGHT, front]}
            >
              {down ? `−${down}` : "0 dB"}
            </Label>
          ))}
          <OrbitControls
            makeDefault
            target={CENTRE}
            enablePan={false}
            minDistance={2.5}
            maxDistance={10}
            maxPolarAngle={Math.PI / 2}
          />
        </Canvas>
      </div>
      <figcaption>
        <strong>
          {point.hz.toFixed(1)} Hz ·{" "}
          {(slices[spot.row].seconds * 1000).toFixed(0)} ms ·{" "}
          {decibels(point.db - top)}
        </strong>
      </figcaption>
    </figure>
  );
}
