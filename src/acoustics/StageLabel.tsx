import { Html } from "@react-three/drei";
import type { ReactNode } from "react";
import type { Vector3Tuple } from "three";

/** Words in a 3D picture, in the font of the page. Drei's `Text` would fetch a font from the internet. */
export const StageLabel = ({
  position,
  children,
}: {
  position: Vector3Tuple;
  children: ReactNode;
}) => (
  <Html
    position={position}
    center
    zIndexRange={[1, 0]}
    style={{ pointerEvents: "none" }}
  >
    <span className="axis-label">{children}</span>
  </Html>
);
