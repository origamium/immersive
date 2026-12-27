import { Grid } from "@react-three/drei";
import { useLight } from "../acoustics/ui";

export const Room = () => {
  const light = useLight();
  return (
    <group>
      {/* Floor */}
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, -0.5, 0]}>
        <planeGeometry args={[8, 8]} />
        <meshBasicMaterial color={light ? "#ececf0" : "#242426"} />
      </mesh>

      {/* Grid for reference */}
      <Grid
        position={[0, -0.49, 0]}
        args={[8, 8]}
        cellSize={0.5}
        cellThickness={0.5}
        cellColor={light ? "#c7c7cc" : "#444444"}
        sectionSize={1}
        sectionThickness={1}
        sectionColor={light ? "#aeaeb2" : "#666666"}
        fadeDistance={10}
        infiniteGrid={false}
      />
    </group>
  );
};
