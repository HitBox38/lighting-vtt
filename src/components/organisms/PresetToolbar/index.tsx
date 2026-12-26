import { Button } from "@/components/ui/button";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { ChevronDown, Trash2 } from "lucide-react";
import { PresetCycleControls } from "@/components/organisms/PresetToolbar/components/PresetCycleControls";
import { SavePresetControls } from "@/components/organisms/PresetToolbar/components/SavePresetControls";
import { usePresetActions } from "@/components/organisms/PresetToolbar/hooks/usePresetActions";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";

export function PresetToolbar() {
  const actions = usePresetActions();

  return (
    <TooltipProvider>
      <Popover>
        <PopoverTrigger asChild>
          <Button
            size="sm"
            variant="ghost"
            className="max-w-[90px] sm:max-w-[180px]"
          >
            <span className="truncate">
              {actions.presets.find((p) => p.id === actions.activePresetId)
                ?.name ?? "Presets"}
            </span>
            <ChevronDown className="size-3 shrink-0" />
          </Button>
        </PopoverTrigger>
        <PopoverContent align="start" sideOffset={14} className="w-80 space-y-3">
          <p className="text-xs text-muted-foreground">
            Save and recall lights, mirrors, and effects together.
          </p>
          <div className="min-w-0">
            <Select
              value={actions.activePresetId || ""}
              onValueChange={actions.handleValueChange}
            >
              <SelectTrigger
                size="sm"
                aria-label="Preset"
                className="w-full *:data-[slot=select-value]:block! *:data-[slot=select-value]:truncate"
              >
                <SelectValue placeholder="Select preset…" />
              </SelectTrigger>
              <SelectContent>
                {actions.presets.length === 0 ? (
                  <div className="p-2 text-center text-sm text-muted-foreground">
                    No presets
                  </div>
                ) : (
                  actions.presets.map((preset) => (
                    <SelectItem key={preset.id} value={preset.id}>
                      {preset.name}
                    </SelectItem>
                  ))
                )}
              </SelectContent>
            </Select>
          </div>
          <div className="flex items-center justify-between gap-2">
            <PresetCycleControls actions={actions} />
            <div className="flex items-center gap-1.5">
              <SavePresetControls actions={actions} />
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    size="icon-sm"
                    variant="outline"
                    className="text-destructive hover:text-destructive"
                    onClick={actions.handleDelete}
                    disabled={!actions.activePresetId}
                    aria-label="Delete Current Preset"
                  >
                    <Trash2 className="size-4" aria-hidden="true" />
                  </Button>
                </TooltipTrigger>
                <TooltipContent side="bottom">
                  <p>Delete Current Preset</p>
                </TooltipContent>
              </Tooltip>
            </div>
          </div>
        </PopoverContent>
      </Popover>
    </TooltipProvider>
  );
}
