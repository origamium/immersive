import { Html, OrbitControls } from "@react-three/drei";
import { Canvas } from "@react-three/fiber";
import { useMemo } from "react";
import { BoxGeometry, EdgesGeometry } from "three";
import { speakerName } from "./defaults";
import type { RoomModel } from "./types";

/** The room as entered, with every loudspeaker in its place. */
export default function MeasurementRoom({
  room,
  selected,
}: {
  room: RoomModel;
  selected: string[];
}) {
  const { width, height, depth } = room;
  const edges = useMemo(
    () => new EdgesGeometry(new BoxGeometry(width, height, depth)),
    [width, height, depth]
  );
  return (
    <div className="stage" role="img" aria-label="部屋の3D表示">
      <Canvas
        camera={{ position: [2.6, 5.4, 8.6], fov: 45 }}
        frameloop="demand"
      >
        <ambientLight intensity={1.2} />
        <directionalLight position={[5, 8, 4]} />
        <lineSegments position={[0, height / 2, 0]} geometry={edges}>
          <lineBasicMaterial color="#636366" />
        </lineSegments>
        {[
          ...room.speakers,
          { id: "席", position: room.listener, label: "席" },
        ].map((s) => (
          <mesh key={s.id} position={s.position}>
            <sphereGeometry args={[0.1, 16, 16]} />
            <meshStandardMaterial
              color={
                s.id === "席"
                  ? "#f2f2f7"
                  : selected.includes(s.id)
                    ? "#0a84ff"
                    : "#8e8e93"
              }
            />
            <Html
              position={[0, 0.25, 0]}
              center
              zIndexRange={[1, 0]}
              style={{ pointerEvents: "none" }}
            >
              <span className="axis-label">{speakerName(s.id)}</span>
            </Html>
          </mesh>
        ))}
        <OrbitControls
          makeDefault
          target={[0, height / 2, 0]}
          enablePan={false}
          minDistance={2}
          maxDistance={20}
        />
      </Canvas>
    </div>
  );
}
