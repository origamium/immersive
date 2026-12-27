import { Sphere } from "@react-three/drei";
import { useLight } from "../acoustics/ui";

export const Listener = () => {
  const color = useLight() ? "#48484a" : "#f2f2f7";
  return (
    <group position={[0, 0, 0]}>
      {/* Head */}
      <Sphere args={[0.15, 16, 16]} position={[0, 0.15, 0]}>
        <meshStandardMaterial color={color} />
      </Sphere>

      {/* Body */}
      <mesh position={[0, -0.2, 0]}>
        <cylinderGeometry args={[0.12, 0.18, 0.4, 16]} />
        <meshStandardMaterial color={color} />
      </mesh>

      {/* Direction indicator (facing forward = -Z direction) */}
      <mesh position={[0, 0.15, -0.2]} rotation={[-Math.PI / 2, 0, 0]}>
        <coneGeometry args={[0.05, 0.15, 8]} />
        <meshStandardMaterial color={color} />
      </mesh>
    </group>
  );
};
