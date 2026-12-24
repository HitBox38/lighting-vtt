import type { ComponentProps } from "react";

type Props = Omit<ComponentProps<"input">, "type" | "min" | "max" | "value" | "onChange"> & {
  min: number;
  max: number;
  value: number;
  onChange(value: number): void;
};

/** Keep native keyboard, touch and assistive controls while matching the light on the map. */
export function LightSlider({ min, max, value, onChange, ...props }: Props) {
  const fill = (value - min) * 100 / (max - min);
  return (
    <input {...props} type="range" min={min} max={max} value={value}
      style={{ backgroundSize: `${fill}% 4px, 100% 4px` }}
      onChange={event => onChange(event.currentTarget.valueAsNumber)} />
  );
}
