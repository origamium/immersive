import { Canvas } from "@react-three/fiber";
import { useState } from "react";
import { Choice } from "../acoustics/ui";
import { Scene } from "../components/Scene";
import { surroundConfigs } from "../configs/speakerConfigs";

/** Where the loudspeakers of the common layouts stand, and which of them play a sound that moves around. */
export default function SpeakerLayouts() {
  const [layout, setLayout] = useState(surroundConfigs[0]),
    [sounds, setSounds] = useState(1);
  return (
    <>
      <div className="stage" role="img" aria-label={`${layout.label}の3D表示`}>
        <Canvas camera={{ position: [0, 6, 6], fov: 50 }}>
          <Scene speakers={layout.speakers} soundObjectCount={sounds} />
        </Canvas>
      </div>
      <Choice
        label="構成"
        value={layout.name}
        options={surroundConfigs.map((c) => [c.name, c.label] as const)}
        onChange={(name) =>
          setLayout(surroundConfigs.find((c) => c.name === name) ?? layout)
        }
      />
      <Choice
        label="動く音の数"
        value={sounds}
        options={[1, 2, 3, 4, 5, 6].map((n) => [n, String(n)] as const)}
        onChange={setSounds}
      />
    </>
  );
}
