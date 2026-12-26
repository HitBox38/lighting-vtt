import { useId, useRef, type KeyboardEvent, type PointerEvent } from "react";
import { Flashlight, Flame } from "lucide-react";
import { DARKNESS_ALPHA, BLUR_STRENGTH } from "@/components/organisms/LightingLayer/constants";
import { aimAt, direction, moveLight, onMap, type MapLight, type Point, type Size } from "./mapLights";

type PreviewProps = {
  image: Size & { url: string; file?: File };
  lights: MapLight[];
  selected: number;
  preview: boolean;
  select(index: number): void;
  change(index: number, light: MapLight): void;
};

// A light cuts a soft hole in the same darkness mask as LightingLayer. Map ink has no geometry.
function Aperture({ light }: { light: MapLight }) {
  const { radius, x, y, intensity } = light;
  if (light.type === "radial") return <circle cx={x} cy={y} r={radius} opacity={intensity} />;
  const half = light.coneAngle * Math.PI / 360;
  const dx = radius * Math.cos(half), dy = radius * Math.sin(half);
  return <path transform={`translate(${x} ${y}) rotate(${direction(light)})`} opacity={intensity}
    d={`M0 0 L${dx} ${-dy} A${radius} ${radius} 0 0 1 ${dx} ${dy}Z`} />;
}

export function ProjectedMap({ image, lights }: Pick<PreviewProps, "image" | "lights">) {
  const id = useId();
  const { width, height } = image;
  const blur = Math.min(BLUR_STRENGTH, Math.min(width, height) / 80);
  const padding = 3 * blur;
  return (
    <div className={image.file ? "map-source" : "map-source sample-parchment"}>
      <img src={image.url} draggable={false} alt={image.file ? "Your local battlemap" : "The bridge and ruined halls of the temple, in black ink on parchment"} />
      <svg aria-hidden="true" viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" width="100%" height="100%">
        <defs>
          <filter id={id + "-blur"} filterUnits="userSpaceOnUse"
            x={-padding} y={-padding} width={width + 2 * padding} height={height + 2 * padding}>
            <feGaussianBlur stdDeviation={blur} />
          </filter>
          <mask id={id} maskUnits="userSpaceOnUse" x="0" y="0" width={width} height={height}>
            <rect width="100%" height="100%" fill="white" />
            <g fill="black" filter={`url(#${id}-blur)`}>
              {lights.map(light => <Aperture key={light.id} light={light} />)}
            </g>
          </mask>
        </defs>
        <rect width="100%" height="100%" fill="black" opacity={DARKNESS_ALPHA} mask={`url(#${id})`} />
      </svg>
    </div>
  );
}

export function LightPreview({ image, lights, selected, preview, select, change }: PreviewProps) {
  const frame = useRef<HTMLDivElement>(null);
  const drag = useRef<{ id: number; offset: Point } | null>(null);
  const { width, height } = image;
  const locate = ({ clientX, clientY }: { clientX: number; clientY: number }) => {
    const rect = frame.current!.getBoundingClientRect();
    return { x: (clientX - rect.left) * width / rect.width, y: (clientY - rect.top) * height / rect.height };
  };

  function grab(e: PointerEvent<HTMLButtonElement>, index: number) {
    if (!e.isPrimary || e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    const at = locate(e);
    const lamp = lights[index];
    drag.current = { id: e.pointerId, offset: { x: at.x - lamp.x, y: at.y - lamp.y } };
    select(index);
  }
  function slide(e: PointerEvent<HTMLButtonElement>, index: number) {
    if (drag.current?.id !== e.pointerId) return;
    const at = locate(e);
    const { offset } = drag.current;
    const point = onMap({ x: at.x - offset.x, y: at.y - offset.y }, image);
    change(index, moveLight(lights[index], point));
  }
  function nudge(e: KeyboardEvent<HTMLButtonElement>, index: number) {
    const step = (e.shiftKey ? 0.08 : 0.02) * Math.min(width, height);
    const by = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[e.key];
    if (!by) return;
    e.preventDefault();
    const lamp = lights[index];
    change(index, moveLight(lamp, onMap({ x: lamp.x + by[0], y: lamp.y + by[1] }, image)));
  }

  return (
    <div className="map-bed">
      <div ref={frame} className="map-picture"
        style={{ aspectRatio: width / height, width: `min(100%, ${66 * width / height}svh)` }}
        onClick={event => {
          if (event.target === frame.current && !preview) {
            const lamp = lights[selected];
            const point = onMap(locate(event), image);
            change(selected, lamp.type === "conic" ? aimAt(lamp, point) : moveLight(lamp, point));
          }
        }}
      >
        <ProjectedMap image={image} lights={lights} />
        {!preview && lights.map((light, index) => (
          <button key={light.id} type="button" className="lamp-handle" aria-pressed={selected === index}
            aria-label={`${light.type === "radial" ? "Torch" : "Spotlight"} ${index + 1}`}
            aria-describedby="move-instructions"
            style={{ left: (light.x / width) * 100 + "%", top: (light.y / height) * 100 + "%" }}
            onFocus={() => select(index)} onClick={() => select(index)}
            onPointerDown={event => grab(event, index)}
            onPointerMove={event => slide(event, index)}
            onLostPointerCapture={() => { drag.current = null; }}
            onKeyDown={event => nudge(event, index)}
          >
            {light.type === "radial" ? <Flame size={17} /> : <Flashlight size={17} />}
          </button>
        ))}
      </div>
    </div>
  );
}
