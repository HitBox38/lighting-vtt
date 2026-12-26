import type { Light } from "@shared/index";

import { DirectedLightHandles } from "@/components/organisms/LightControls/components/DirectedLightHandles";
import { RadialLightHandles } from "@/components/organisms/LightControls/components/RadialLightHandles";
import type { LightHandlePointerHandlers } from "@/components/organisms/LightControls/types";

interface LightHandleSetProps extends Omit<LightHandlePointerHandlers, "onPointerOver" | "onPointerOut"> {
  light: Light;
  radialAngle: number;
  onHover: (lightId: string | null) => void;
}

export function LightHandleSet({ light, radialAngle, onHover, ...pointerHandlers }: LightHandleSetProps) {
  // Made here, not in the list, so that they stay the same while another light is dragged.
  const onPointerOver = () => onHover(light.id);
  const onPointerOut = () => onHover(null);
  const handlers = { ...pointerHandlers, onPointerOver, onPointerOut };
  switch (light.type) {
    case "radial":
      return <RadialLightHandles light={light} radialAngle={radialAngle} {...handlers} />;
    case "conic":
    case "line":
      return <DirectedLightHandles light={light} {...handlers} />;
    default: {
      const _exhaustive: never = light;
      return _exhaustive;
    }
  }
}
