import { useEffect, useRef, useState } from "react";
import { Eye, Flashlight, Flame, ImagePlus, LockKeyhole, Map, Pencil, Plus, RotateCcw, Trash2 } from "lucide-react";
import { SaveScene } from "../sceneDraft/SaveScene";
import { forgetDraft } from "../sceneDraft/storage";
import { usePostHog } from "@posthog/react";
import { ANALYTICS_EVENTS } from "@/lib/analytics";
import { LightPreview, ProjectedMap } from "./LightPreview";
import { PlayerWindow } from "./PlayerWindow";
import { LightSlider } from "./LightSlider";
import { aim, direction, formats, initialLights, maxLights, newLight, torch, validateMap, type MapLight, type Size } from "./mapLights";

type MapSource = Size & { url: string; file?: File };
const sample: MapSource = { url: "/landing/temple-ink-2400.webp", width: 1690, height: 959 };

export function MapStudio({ onCustomMap }: { onCustomMap: (hasMap: boolean) => void }) {
  const posthog = usePostHog();
  const [image, setImage] = useState(sample);
  const [lights, setLights] = useState(() => initialLights(sample));
  const [selected, setSelected] = useState(0);
  const [preview, setPreview] = useState(false);
  const [over, setOver] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const picker = useRef<HTMLInputElement>(null);
  const studio = useRef<HTMLElement>(null);
  const request = useRef(0);
  const active = lights[selected];
  const unit = Math.min(image.width, image.height) / 100;

  useEffect(() => () => { request.current++; }, []);
  useEffect(() => () => { if (image.file) URL.revokeObjectURL(image.url); }, [image]);

  function reset(next: MapSource, restored?: MapLight[]) {
    request.current++;
    if (image.file && next.file !== image.file) forgetDraft();
    setImage(next);
    onCustomMap(!!next.file);
    setLights(restored ?? initialLights(next));
    setSelected(0);
    setPreview(false);
    setLoading(false);
    setError("");
  }

  async function choose(file: File | undefined, restored?: MapLight[]) {
    if (!file) return;
    const ticket = ++request.current;
    setLoading(true);
    setError("");
    let pending: string | undefined;
    try {
      const invalid = await validateMap(file);
      if (ticket !== request.current) return;
      if (invalid) {
        setError(invalid);
        return;
      }
      pending = URL.createObjectURL(file);
      const source = new Image();
      source.src = pending;
      await source.decode();
      if (ticket !== request.current) return;
      if (!source.naturalWidth || !source.naturalHeight) throw new Error("Empty map");
      reset({ file, url: pending, width: source.naturalWidth, height: source.naturalHeight }, restored);
      pending = undefined;
      if (!restored) posthog.capture(ANALYTICS_EVENTS.LandingShowcaseChanged, { view: "local_map" });
    } catch {
      if (ticket === request.current) setError("This image couldn’t be opened. Try another PNG, JPEG or WebP.");
    } finally {
      if (pending) URL.revokeObjectURL(pending);
      if (ticket === request.current) setLoading(false);
    }
  }

  function change(index: number, updated: MapLight) {
    setLights(previous => previous.map((light, i) => index === i ? updated : light));
  }
  function add() {
    const extra = Array.from({ length: maxLights }, (_, i) => newLight(image, i))
      .find(next => !lights.some(light => light.id === next.id));
    if (extra) {
      setLights([...lights, extra]);
      setSelected(lights.length);
    }
  }
  function remove() {
    if (lights.length === 1) return;
    setLights(lights.filter((_, i) => i !== selected));
    setSelected(Math.max(0, selected - 1));
  }

  return (
    <section ref={studio} tabIndex={-1} className="table-wrap map-studio" id="try-map" data-analytics-block="" data-dropping={over}
      aria-labelledby="map-title"
      onDragOver={event => {
        if (!event.dataTransfer.types.includes("Files")) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = "copy";
        setOver(true);
      }}
      onDragLeave={event => {
        if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) setOver(false);
      }}
      onDrop={event => {
        event.preventDefault();
        setOver(false);
        void choose(event.dataTransfer.files[0]);
      }}
    >
      <div className="map-copy">
        <p className="table-kicker"><Map size={18} aria-hidden="true" /> Try it without an account</p>
        <h2 className="table-title" id="map-title">Light your <em>own map.</em></h2>
        <p className="table-description">
          {image.file ? "Open Player View on a second screen to test your lighting. Continue to save this scene to your library."
            : "Drop in a battlemap or practice on the ruins. Move a torch, aim a spotlight and try it on your TV."}
        </p>
        <input type="file" accept={formats.join(",")} hidden ref={picker} aria-label="Choose a map image"
          onChange={event => {
            void choose(event.target.files?.[0]);
            event.target.value = "";
          }}
        />
        <div className="map-choices">
          <SaveScene
            draft={image.file && !loading ? { file: image.file, lights } : null}
            className="table-button primary"
            onResume={restored => {
              if (restored) void choose(restored.file, restored.lights);
              studio.current?.focus({ preventScroll: true });
              studio.current?.scrollIntoView({ block: "start" });
            }}
          />
          <div className="map-files">
            <button type="button" className={image.file ? "table-text-button" : "table-button primary"}
              onClick={() => picker.current?.click()}>
              <ImagePlus size={17} aria-hidden="true" />
              {image.file ? "Change map" : "Choose a map"}
            </button>
            {image.file && <button type="button" className="table-text-button" onClick={() => reset(sample)}>Remove map</button>}
          </div>
        </div>
        <p className="table-note" role="status">{loading ? "Reading your map…" : "PNG, JPEG or WebP up to 4 MB"}</p>
        {error && <p className="map-error" role="alert">{error}</p>}
        <p className="map-privacy"><LockKeyhole size={15} aria-hidden="true" /> Stays in this browser until you confirm upload.</p>
      </div>
      <div className="map-workbench">
        <div className="map-file">
          <strong>{image.file ? image.file.name : "Sample · Temple ruins"}</strong>
          <button type="button" className="table-text-button" onClick={() => setPreview(!preview)}>
            {preview ? <Pencil size={16} /> : <Eye size={16} />}{preview ? "Edit lights" : "Preview"}
          </button>
          <button type="button" className="table-icon" aria-label="Reset lights" onClick={() => reset(image)}><RotateCcw size={16} /></button>
        </div>
        <LightPreview image={image} lights={lights} selected={selected} preview={preview} change={change} select={setSelected} />
        <div className="map-controls">
          <div className="map-rail">
            <div className="map-selector" role="group" aria-label="Selected light">
              {lights.map((light, index) => (
                <button type="button" key={light.id} aria-label={`Select light ${index + 1}`} aria-pressed={index === selected} onClick={() => setSelected(index)}>
                  {index + 1}
                </button>
              ))}
              <button type="button" disabled={lights.length === maxLights} aria-label="Add light" onClick={add}><Plus size={17} /></button>
              <button type="button" disabled={lights.length === 1} aria-label="Remove selected light" onClick={remove}><Trash2 size={15} /></button>
            </div>
            <div className="map-types" role="group" aria-label="Light type">
              <button type="button" aria-pressed={active.type === "radial"} onClick={() => change(selected, torch(active))}>
                <Flame size={16} />Torch
              </button>
              <button type="button" aria-pressed={active.type === "conic"} onClick={() => {
                if (active.type !== "conic") change(selected, aim(active, active.x > image.width / 2 ? -150 : -30));
              }}>
                <Flashlight size={16} />Spotlight
              </button>
            </div>
          </div>
          <div className="map-adjust">
            <label><span>Radius <span aria-hidden="true">{Math.round(active.radius)} px</span></span>
              <LightSlider min={4} max={95} step={0.5} value={active.radius / unit}
                aria-valuetext={`${Math.round(active.radius)} pixels`}
                onChange={value => {
                  const resized = { ...active, radius: value * unit };
                  change(selected, active.type === "conic" ? aim(resized, direction(active)) : resized);
                }} />
            </label>
            <label><span>Intensity <span aria-hidden="true">{Math.round(active.intensity * 100)}%</span></span>
              <LightSlider min={0} max={100} value={Math.round(active.intensity * 100)}
                aria-valuetext={`${Math.round(active.intensity * 100)}%`}
                onChange={value => change(selected, { ...active, intensity: value / 100 })} />
            </label>
            {active.type === "conic" && (
              <label><span>Direction <span aria-hidden="true">{direction(active)}°</span></span>
                <LightSlider min={-180} max={180} value={direction(active)}
                  aria-valuetext={`${direction(active)} degrees`}
                  onChange={value => change(selected, aim(active, value))} />
              </label>
            )}
          </div>
        </div>
        <div className="map-projection">
          <p className="map-help" id="move-instructions">
            {preview ? "Light markers hidden." : active.type === "conic" ? "Drag to move. Tap the map to aim." : "Drag a light or use the arrow keys."} Lights pass through walls.
          </p>
          {/* A different file needs explicit permission to go up on the TV. */}
          <PlayerWindow key={image.url} source="map">
            <div style={{ position: "relative", aspectRatio: image.width / image.height, width: `min(100vw, ${100 * image.width / image.height}dvh)` }}>
              <ProjectedMap image={image} lights={lights} />
            </div>
          </PlayerWindow>
        </div>
        {over && <div className="map-drop">Drop your map here</div>}
      </div>
    </section>
  );
}
