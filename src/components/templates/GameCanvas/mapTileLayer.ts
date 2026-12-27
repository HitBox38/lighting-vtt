import { ImageSource, Sprite, Texture, type Application, type Container } from "pixi.js";
import { mapTileGrid, OVERVIEW_SIDE, TILE_SIZE, type MapTileLevel } from "@shared/mapTiles";
import type { MapTileSet } from "@/components/templates/GameCanvas/types";
import { requestFrame } from "@/lib/renderOnChange";
import { decodeImage } from "@/utils/decodeImage";

const TILE_BYTES = TILE_SIZE * TILE_SIZE * 4;
/** As much as a 4096 px map. */
const TOUCH_MEMORY_LIMIT = 64 * 1024 * 1024;
/** For the view alone. A 1366x1024 tablet at 2x needs up to 108 MB, a 412x915 phone at 3.5x 98 MB. */
const TOUCH_VIEW_LIMIT = 112 * 1024 * 1024;
/** A 4K screen shows up to 160 MB. */
const DESKTOP_MEMORY_LIMIT = 192 * 1024 * 1024;
/** Tiles being downloaded, decoded or waiting for the GPU. Each is decoded once, to 1 MB. */
const MAX_LOADING = 6;
/** Keeps a fast connection from filling a frame with uploads. */
const UPLOADS_PER_FRAME = 2;
const MAX_ATTEMPTS = 3;
const RETRY_MS = 1000;

/**
 * Keeps the tiles that `layer`'s parent, the camera, shows in `layer`, plus one ring around them. They all
 * come from one level: the smallest with a pixel for every pixel of the screen. Tiles take at most
 * `memoryLimit` on the GPU, or up to `viewLimit` while those on the screen need that. When a view could need
 * more, all of it comes from a smaller level, so no part is softer than the rest. The overview lies underneath,
 * for a tile that is late or missing.
 */
export function createMapTileLayer(
  app: Application,
  layer: Container,
  { width, height, baseUrl, keys }: MapTileSet,
  memoryLimit = matchMedia("(pointer: coarse)").matches ? TOUCH_MEMORY_LIMIT : DESKTOP_MEMORY_LIMIT,
  viewLimit = Math.max(memoryLimit, TOUCH_VIEW_LIMIT),
): () => void {
  const grid = mapTileGrid(width, height);
  if (!grid) return () => {};
  const { levels } = grid;
  const overviewScale = OVERVIEW_SIDE / Math.max(width, height);
  const maxTiles = Math.floor(memoryLimit / TILE_BYTES);
  const maxViewTiles = Math.floor(viewLimit / TILE_BYTES);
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
  /** Null while the overview is enough. */
  let level: MapTileLevel | null = null;
  let inView: number[] = [];
  /** Those in view, nearest to its middle first, then the ring around them. */
  let wanted: number[] = [];
  let camera = "";
  let contextLost = false;

  /** How large a tile of `level` is on the screen. */
  const sizeOnScreen = (level: MapTileLevel) => TILE_SIZE * width / level.width * layer.parent!.scale.x;

  /** Wherever the camera is, so panning never changes the level. */
  const alwaysFits = (level: MapTileLevel) => {
    const tileSize = sizeOnScreen(level);
    return Math.min(level.columns, Math.ceil(app.screen.width / tileSize) + 1)
      * Math.min(level.rows, Math.ceil(app.screen.height / tileSize) + 1) <= maxViewTiles;
  };

  /** Chooses the level and its tiles for where the camera is now. */
  const findWanted = () => {
    inView = [];
    wanted = [];
    level = null;
    const { x, y, scale } = layer.parent!;
    const density = scale.x * app.renderer.resolution;
    if (density <= overviewScale) return;
    const enough = levels.filter((candidate) => candidate.width / width >= density).length - 1;
    level = levels.slice(Math.max(0, enough)).find(alwaysFits) ?? null;
    if (!level) return;

    const { columns, rows, firstFile } = level;
    const tileSize = sizeOnScreen(level);
    const left = -x / tileSize;
    const top = -y / tileSize;
    const right = left + app.screen.width / tileSize;
    const bottom = top + app.screen.height / tileSize;
    const found: { file: number; ring: boolean; distance: number }[] = [];
    for (let row = Math.max(0, Math.floor(top) - 1); row <= Math.min(rows - 1, Math.floor(bottom) + 1); row++) {
      for (let column = Math.max(0, Math.floor(left) - 1); column <= Math.min(columns - 1, Math.floor(right) + 1); column++) {
        found.push({
          file: firstFile + row * columns + column,
          ring: column + 1 <= left || column >= right || row + 1 <= top || row >= bottom,
          distance: Math.hypot(column + 0.5 - (left + right) / 2, row + 0.5 - (top + bottom) / 2),
        });
      }
    }
    inView = found.filter(({ ring }) => !ring).map(({ file }) => file);
    // The map is off screen.
    if (inView.length === 0) return;
    wanted = found.sort((a, b) => Number(a.ring) - Number(b.ring) || a.distance - b.distance)
      .slice(0, Math.max(maxTiles, inView.length)).map(({ file }) => file);
  };

  const removeTile = (file: number) => {
    const { sprite, texture } = shown.get(file)!;
    shown.delete(file);
    // The stage may have destroyed the sprite already, but never its texture.
    if (!sprite.destroyed) sprite.destroy();
    texture.destroy(true);
  };

  const isOnScreen = ({ sprite }: { sprite: Sprite }) => {
    const { x, y, scale } = layer.parent!;
    const left = x + sprite.x * scale.x;
    const top = y + sprite.y * scale.y;
    return left < app.screen.width && left + sprite.width * scale.x > 0 && top < app.screen.height && top + sprite.height * scale.y > 0;
  };

  /** Removes tiles that are not wanted, oldest first, until `limit` are left. */
  const trim = (limit: number, keepOnScreen = false) => {
    for (const [file, tile] of shown) {
      if (shown.size <= limit) return;
      if (!wanted.includes(file) && !(keepOnScreen && isOnScreen(tile))) removeTile(file);
    }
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
    const { x, y, scale } = layer.parent!;
    const { resolution } = app.renderer;
    const next = [x, y, scale.x, app.screen.width, app.screen.height, resolution].join();
    if (next === camera) return;
    camera = next;
    const oldLevel = level;
    findWanted();
    layer.visible = level !== null;
    const keep = new Set(wanted);
    for (const file of [...loading.keys()]) if (!keep.has(file)) abort(file);
    for (const file of wanted) {
      const tile = shown.get(file);
      if (!tile) continue;
      shown.delete(file);
      shown.set(file, tile);
      // Above what is left of the old level.
      if (level !== oldLevel) layer.addChild(tile.sprite);
    }
    loadWanted();
  };

  /** Tiles of other levels fill the gaps while this one loads. Then they are hidden, because they are sharper or softer. */
  const hideOtherLevels = () => {
    if (!level) return;
    const end = level.firstFile + level.columns * level.rows;
    const complete = inView.every((file) => shown.has(file));
    for (const [file, { sprite }] of shown) sprite.visible = !complete || (file >= level.firstFile && file < end);
  };

  const showTile = ({ file, image }: { file: number; image: ImageBitmap }) => {
    // Whatever is decoded is wanted and of this level. Tiles of another level that fill a gap on the screen stay if they can.
    trim(Math.max(maxTiles, wanted.length) - 1, true);
    trim(maxViewTiles - 1);
    const source = new ImageSource({ resource: image, alphaMode: "premultiply-alpha-on-upload" });
    app.renderer.texture.initSource(source);
    // Only the GPU's copy is needed from here on. A lost context loads the tile again.
    image.close();
    const texture = new Texture({ source });
    const sprite = new Sprite(texture);
    const { width: levelWidth, height: levelHeight, columns, firstFile } = level!;
    const [scaleX, scaleY] = [width / levelWidth, height / levelHeight];
    sprite.scale.set(scaleX, scaleY);
    sprite.position.set(
      ((file - firstFile) % columns) * TILE_SIZE * scaleX,
      Math.floor((file - firstFile) / columns) * TILE_SIZE * scaleY,
    );
    layer.addChild(sprite);
    shown.set(file, { sprite, texture });
    loading.delete(file);
  };

  const update = () => {
    if (contextLost || !layer.parent) return;
    followCamera();
    for (const tile of decoded.splice(0, UPLOADS_PER_FRAME)) showTile(tile);
    hideOtherLevels();
    if (decoded.length > 0) requestFrame(app);
    loadWanted();
    if (loading.size === 0) trim(Math.max(maxTiles, wanted.length));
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
