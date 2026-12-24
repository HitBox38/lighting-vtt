import type { ConicLight, RadialLight } from "@shared/index";

export type MapLight = RadialLight | ConicLight;
export type Size = { width: number; height: number };
export type Point = { x: number; y: number };
export const maxLights = 4;
export const maxFileSize = 4 * 1024 * 1024;
export const formats = ["image/png", "image/jpeg", "image/webp"];

export async function validateMap(file: File) {
  if (file.size > maxFileSize) return "Choose a smaller map, up to 4 MB.";
  if (formats.includes(file.type)) {
    const bytes = new Uint8Array(await file.slice(0, 12).arrayBuffer());
    const header = String.fromCharCode(...bytes);
    if (file.type === "image/png" && header.startsWith("\x89PNG\r\n\x1a\n")) return;
    if (file.type === "image/jpeg" && header.startsWith("\xff\xd8\xff")) return;
    if (file.type === "image/webp" && header.startsWith("RIFF") && header.endsWith("WEBP")) return;
  }
  return "Choose a PNG, JPEG or WebP map.";
}

export function onMap(point: Point, { width, height }: Size) {
  return {
    x: Math.max(0, Math.min(point.x, width)),
    y: Math.max(0, Math.min(point.y, height)),
  };
}

export function moveLight(light: MapLight, { x, y }: Point): MapLight {
  if (light.type === "radial") return { ...light, x, y };
  return { ...light, x, y, targetX: light.targetX + x - light.x, targetY: light.targetY + y - light.y };
}

export function direction(light: ConicLight) {
  return Math.round(Math.atan2(light.targetY - light.y, light.targetX - light.x) * 180 / Math.PI);
}

export function aimAt(light: ConicLight, point: Point) {
  const dx = point.x - light.x, dy = point.y - light.y;
  if (!dx && !dy) return light;
  return aim(light, Math.round(Math.atan2(dy, dx) * 180 / Math.PI));
}

export function aim(light: MapLight, degrees: number): ConicLight {
  const angle = degrees * Math.PI / 180;
  return {
    ...light, type: "conic", coneAngle: 54,
    targetX: light.x + light.radius * Math.cos(angle),
    targetY: light.y + light.radius * Math.sin(angle),
  };
}

export function torch(light: MapLight): RadialLight {
  const { id, x, y, radius, color, intensity, hidden, locked } = light;
  return { id, type: "radial", x, y, radius, color, intensity, hidden, locked };
}

export function newLight({ width, height }: Size, index: number): MapLight {
  const [x, y] = [[0.3, 0.61], [0.735, 0.61], [0.5, 0.28], [0.53, 0.8]][index];
  const light: RadialLight = {
    id: `lamp-${index + 1}`, type: "radial", locked: false, hidden: false,
    x: x * width, y: y * height, radius: Math.min(width, height) * (index === 1 ? 0.48 : 0.225),
    color: "#ffffff", intensity: 1,
  };
  return index === 1 ? aim(light, -130) : light;
}

export function initialLights(size: Size) {
  return [newLight(size, 0), newLight(size, 1)];
}
