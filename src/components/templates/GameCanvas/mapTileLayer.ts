import { ImageSource, Sprite, Texture, type Application, type Container } from "pixi.js";
import { mapTileGrid, OVERVIEW_SIDE, TILE_SIZE } from "@shared/mapTiles";
import type { MapTileSet } from "@/components/templates/GameCanvas/types";
import { requestFrame } from "@/lib/renderOnChange";
import { decodeImage } from "@/utils/decodeImage";

const TILE_BYTES = TILE_SIZE * TILE_SIZE * 4;
/** As much as a 4096 px map. The most a phone shows at once is about 20 MB, a tablet 45 MB. */
const TOUCH_MEMORY_LIMIT = 64 * 1024 * 1024;
/** A 4K screen at the lowest zoom shows up to 170 MB. */
const DESKTOP_MEMORY_LIMIT = 192 * 1024 * 1024;
/** Tiles being downloaded, decoded or waiting for the GPU. Each is decoded once, to 1 MB. */
const MAX_LOADING = 6;
/** Keeps a fast connection from filling a frame with uploads. */
const UPLOADS_PER_FRAME = 2;
const MAX_ATTEMPTS = 3;
const RETRY_MS = 1000;

/**
 * Keeps the full-size tiles that `layer`'s parent, the camera, shows in `layer`, plus one ring around
 * them. The overview lies underneath, so a tile that is late or missing only looks softer. Tiles never
 * take more GPU memory than `memoryLimit`: when the view alone needs more, its edges keep the overview.
 */
export function createMapTileLayer(
  app: Application,
  layer: Container,
  { width, height, baseUrl, keys }: MapTileSet,
  memoryLimit = matchMedia("(pointer: coarse)").matches ? TOUCH_MEMORY_LIMIT : DESKTOP_MEMORY_LIMIT,
): () => void {
  const grid = mapTileGrid(width, height);
  if (!grid) return () => {};
  const { columns, rows } = grid;
  const overviewScale = OVERVIEW_SIDE / Math.max(width, height);
  const maxTiles = Math.floor(memoryLimit / TILE_BYTES);
  const { canvas } = app;

  /** On the GPU. The tile needed longest ago is first. The texture apart, because a destroyed sprite forgets it. */
  const shown = new Map<number, { sprite: Sprite; texture: Texture }>();
  const loading = new Map<number, AbortController>();
  const decoded: { file: number; image: ImageBitmap }[] = [];
  const attempts = new Map<number, number>();
  /** Failed tiles that wait for another try, or get none. */
  const resting = new Set<number>();
  const timers = new Set<ReturnType<typeof setTimeout>>();
  const stopped = new AbortController();
  let wanted: number[] = [];
  let camera = "";
  let contextLost = false;

  /** Files of the tiles in view, nearest to its middle first, then those of the ring around it. */
  const findWanted = () => {
    const { x, y, scale } = layer.parent!;
    const left = -x / scale.x / TILE_SIZE;
    const top = -y / scale.y / TILE_SIZE;
    const right = left + app.screen.width / scale.x / TILE_SIZE;
    const bottom = top + app.screen.height / scale.y / TILE_SIZE;
    const found: { file: number; ring: boolean; distance: number }[] = [];
    for (let row = Math.max(0, Math.floor(top) - 1); row <= Math.min(rows - 1, Math.floor(bottom) + 1); row++) {
      for (let column = Math.max(0, Math.floor(left) - 1); column <= Math.min(columns - 1, Math.floor(right) + 1); column++) {
        found.push({
          file: 1 + row * columns + column,
          ring: column + 1 <= left || column >= right || row + 1 <= top || row >= bottom,
          distance: Math.hypot(column + 0.5 - (left + right) / 2, row + 0.5 - (top + bottom) / 2),
        });
      }
    }
    // The map is off screen.
    if (found.every(({ ring }) => ring)) return [];
    return found.sort((a, b) => Number(a.ring) - Number(b.ring) || a.distance - b.distance)
      .slice(0, maxTiles).map(({ file }) => file);
  };

  const removeTile = (file: number) => {
    const { sprite, texture } = shown.get(file)!;
    shown.delete(file);
    // The stage may have destroyed the sprite already, but never its texture.
    if (!sprite.destroyed) sprite.destroy();
    texture.destroy(true);
  };

  const load = async (file: number) => {
    const controller = new AbortController();
    loading.set(file, controller);
    try {
      const response = await fetch(baseUrl + keys[file], { signal: controller.signal });
      if (!response.ok) throw new Error(`Map tile ${file}: ${response.status}`);
      const blob = await response.blob();
      controller.signal.throwIfAborted();
      const image = await decodeImage(blob);
      if (controller.signal.aborted) return image.close();
      // Stays in `loading` until it is on the GPU, so a hidden page does not pile up decoded tiles.
      decoded.push({ file, image });
      requestFrame(app);
    } catch {
      if (controller.signal.aborted) return;
      loading.delete(file);
      const attempt = (attempts.get(file) ?? 0) + 1;
      attempts.set(file, attempt);
      resting.add(file);
      if (attempt < MAX_ATTEMPTS) {
        const timer = setTimeout(() => {
          timers.delete(timer);
          resting.delete(file);
          loadWanted();
        }, RETRY_MS * 4 ** (attempt - 1));
        timers.add(timer);
      }
      loadWanted();
    }
  };

  const loadWanted = () => {
    for (const file of wanted) {
      if (loading.size >= MAX_LOADING) return;
      if (!shown.has(file) && !loading.has(file) && !resting.has(file)) void load(file);
    }
  };

  const abort = (file: number) => {
    loading.get(file)?.abort();
    loading.delete(file);
    const index = decoded.findIndex((tile) => tile.file === file);
    if (index >= 0) decoded.splice(index, 1)[0].image.close();
  };

  const followCamera = () => {
    if (!layer.parent) return;
    const { x, y, scale } = layer.parent;
    const { resolution } = app.renderer;
    const next = [x, y, scale.x, app.screen.width, app.screen.height, resolution].join();
    if (next === camera) return;
    camera = next;
    // Until then the overview has a pixel for every pixel of the screen.
    layer.visible = scale.x * resolution > overviewScale;
    wanted = layer.visible ? findWanted() : [];
    const keep = new Set(wanted);
    for (const file of [...loading.keys()]) if (!keep.has(file)) abort(file);
    for (const file of wanted) {
      const tile = shown.get(file);
      if (!tile) continue;
      shown.delete(file);
      shown.set(file, tile);
    }
    loadWanted();
  };

  const showTile = ({ file, image }: { file: number; image: ImageBitmap }) => {
    // Whatever is decoded is wanted, and `wanted` fits the limit, so the first ones are not in view.
    for (const old of shown.keys()) {
      if (shown.size < maxTiles) break;
      removeTile(old);
    }
    const source = new ImageSource({ resource: image, alphaMode: "premultiply-alpha-on-upload" });
    app.renderer.texture.initSource(source);
    // Only the GPU's copy is needed from here on. A lost context loads the tile again.
    image.close();
    const texture = new Texture({ source });
    const sprite = new Sprite(texture);
    sprite.position.set(((file - 1) % columns) * TILE_SIZE, Math.floor((file - 1) / columns) * TILE_SIZE);
    layer.addChild(sprite);
    shown.set(file, { sprite, texture });
    loading.delete(file);
  };

  const update = () => {
    if (contextLost) return;
    followCamera();
    if (decoded.length === 0) return;
    for (const tile of decoded.splice(0, UPLOADS_PER_FRAME)) showTile(tile);
    if (decoded.length > 0) requestFrame(app);
    loadWanted();
  };

  const clear = () => {
    for (const file of [...loading.keys()]) abort(file);
    for (const file of [...shown.keys()]) removeTile(file);
  };
  const tryAgain = () => {
    attempts.clear();
    resting.clear();
    camera = "";
    requestFrame(app);
  };

  // Runs before the canvas is drawn, and only while something changes. See renderOnChange.
  app.ticker.add(update);
  canvas.addEventListener("webglcontextlost", () => {
    contextLost = true;
    clear();
  }, { signal: stopped.signal });
  canvas.addEventListener("webglcontextrestored", () => {
    contextLost = false;
    tryAgain();
  }, { signal: stopped.signal });
  window.addEventListener("online", tryAgain, { signal: stopped.signal });
  requestFrame(app);

  return () => {
    stopped.abort();
    for (const timer of timers) clearTimeout(timer);
    wanted = [];
    // Null once the application is destroyed.
    app.ticker?.remove(update);
    clear();
  };
}
