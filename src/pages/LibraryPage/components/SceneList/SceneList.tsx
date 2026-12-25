import { Clock, Layers, Lightbulb } from "lucide-react";
import { useNavigate } from "react-router-dom";

import {
  countLabel,
  formatRelativeTime,
  handleActivateKey,
  openLibraryScene,
  scenePicture,
} from "@/pages/LibraryPage/helpers";
import type { Doc } from "../../../../../convex/_generated/dataModel";

interface SceneListProps {
  scenes: Array<Doc<"scenes">>;
}

export function SceneList({ scenes }: SceneListProps) {
  const navigate = useNavigate();
  const openScene = (sceneId: string) => openLibraryScene(navigate, sceneId);

  return (
    <div data-analytics-private className="divide-y divide-border/50 overflow-hidden rounded-lg border border-border/50">
      {scenes.map((scene, index) => (
        <div
          key={scene._id}
          role="button"
          tabIndex={0}
          onClick={() => openScene(scene._id)}
          onKeyDown={(event) => handleActivateKey(event, () => openScene(scene._id))}
          className="grid grid-cols-[4rem_minmax(0,1fr)] cursor-pointer items-center gap-x-3 gap-y-2 px-3 py-3 sm:flex sm:gap-4 sm:px-4 animate-fade-slide-up transition-colors hover:bg-muted/50"
          style={{ animationDelay: `${Math.min(index * 30, 300)}ms` }}>
          <div className="row-span-2 h-12 w-16 shrink-0 sm:w-20 overflow-hidden rounded-md bg-muted">
            <img
              {...scenePicture(scene)}
              alt={`Map for ${scene.name}`}
              className="h-full w-full object-cover"
              loading="lazy"
            />
          </div>
          <div className="min-w-0 flex-1">
            <h3 className="truncate text-sm font-medium">{scene.name}</h3>
          </div>
          <div className="col-start-2 flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-xs sm:shrink-0 sm:gap-5 text-muted-foreground">
            <span
              className="inline-flex items-center gap-1.5"
              title={countLabel(scene.lights.length, "light")}>
              <Lightbulb className="h-3.5 w-3.5" />
              {scene.lights.length}
            </span>
            <span
              className="inline-flex items-center gap-1.5"
              title={countLabel(scene.presets.length, "preset")}>
              <Layers className="h-3.5 w-3.5" />
              {scene.presets.length}
            </span>
            <span
              className="inline-flex items-center sm:w-20 sm:justify-end gap-1.5 tabular-nums"
              title={new Date(scene.updatedAt).toLocaleString()}>
              <Clock className="h-3.5 w-3.5" />
              {formatRelativeTime(scene.updatedAt)}
            </span>
          </div>
        </div>
      ))}
    </div>
  );
}
