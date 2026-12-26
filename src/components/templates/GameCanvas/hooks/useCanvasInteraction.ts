import { useCallback, useEffect, useRef, useState } from "react";
import type {
  Application as PixiApplication,
  Container as PixiContainer,
  FederatedPointerEvent,
} from "pixi.js";
import { usePostHog } from "@posthog/react";

import { attachPlayerTouchNavigation } from "../playerTouchNavigation";
import { MAX_ZOOM, MIN_ZOOM, ZOOM_STEP } from "@/components/templates/GameCanvas/constants";
import {
  clampScale,
  getCanvasFromApp,
} from "@/components/templates/GameCanvas/helpers";
import { useTokenStore } from "@/stores/tokenStore/tokenStore";
import { ANALYTICS_EVENTS } from "@/lib/analytics";
import { renderOnChange } from "@/lib/renderOnChange";

export function useCanvasInteraction({
  isGM,
  mapTexture,
  viewportSize,
}: {
  isGM: boolean;
  /** The map, or the size it will have while only its preview is on screen. */
  mapTexture: { width: number; height: number } | null;
  viewportSize: { width: number; height: number };
}) {
  const posthog = usePostHog();
  // Read single fields: subscribing to `tokens` here would re-render the whole canvas on every drag move.
  const placementTemplateId = useTokenStore((state) => state.placementTemplateId);
  const addTokenInstance = useTokenStore((state) => state.addTokenInstance);
  const appRef = useRef<PixiApplication | null>(null);
  const containerRef = useRef<PixiContainer | null>(null);
  const [containerMounted, setContainerMounted] = useState(false);
  const cleanupRef = useRef<(() => void) | null>(null);
  const isGMRef = useRef(isGM);
  const posthogRef = useRef(posthog);
  const placementTemplateIdRef = useRef<string | null>(placementTemplateId);
  const addTokenInstanceRef = useRef(addTokenInstance);
  const mapTextureRef = useRef(mapTexture);
  const viewportSizeRef = useRef(viewportSize);
  const panStateRef = useRef({
    dragging: false,
    pointerId: null as number | null,
    lastX: 0,
    lastY: 0,
  });

  useEffect(() => {
    isGMRef.current = isGM;
    mapTextureRef.current = mapTexture;
    viewportSizeRef.current = viewportSize;
    posthogRef.current = posthog;
    placementTemplateIdRef.current = placementTemplateId;
    addTokenInstanceRef.current = addTokenInstance;
  });

  const attachContainer = useCallback((container: PixiContainer | null) => {
    containerRef.current = container;
    setContainerMounted(container !== null);
  }, []);

  // Depends on the size, not the texture: replacing the preview must not undo the user's pan.
  const mapWidth = mapTexture?.width;
  const mapHeight = mapTexture?.height;
  useEffect(() => {
    const container = containerRef.current;
    if (!containerMounted || !container || !mapWidth || !mapHeight) {
      return;
    }
    if (!isGM && viewportSize.width < 1024) {
      container.scale.set(Math.min(1, viewportSize.width / mapWidth, viewportSize.height / mapHeight));
    }
    container.position.set(
      (viewportSize.width - mapWidth * container.scale.x) / 2,
      (viewportSize.height - mapHeight * container.scale.y) / 2,
    );
  }, [containerMounted, isGM, mapWidth, mapHeight, viewportSize.height, viewportSize.width]);

  const clampPlayerScale = (scale: number) => {
    const texture = mapTextureRef.current;
    const size = viewportSizeRef.current;
    const minimum = texture
      ? Math.min(MIN_ZOOM, size.width / texture.width, size.height / texture.height)
      : MIN_ZOOM;
    return Math.min(MAX_ZOOM, Math.max(minimum, scale));
  };

  const fitMap = () => {
    const container = containerRef.current;
    const texture = mapTextureRef.current;
    const size = viewportSizeRef.current;
    if (!container || !texture) return;
    const scale = Math.min(1, size.width / texture.width, size.height / texture.height);
    container.scale.set(scale);
    container.position.set((size.width - texture.width * scale) / 2, (size.height - texture.height * scale) / 2);
  };

  const zoomMap = (direction: 1 | -1) => {
    const container = containerRef.current;
    const size = viewportSizeRef.current;
    if (!container) return;
    const scale = container.scale.x;
    const nextScale = clampPlayerScale(scale * ZOOM_STEP ** (direction * 2));
    const worldX = (size.width / 2 - container.x) / scale;
    const worldY = (size.height / 2 - container.y) / scale;
    container.scale.set(nextScale);
    container.position.set(size.width / 2 - worldX * nextScale, size.height / 2 - worldY * nextScale);
  };

  const getViewportCenterWorld = () => {
    const container = containerRef.current;
    const scale = container?.scale?.x ?? 1;
    return {
      x: (viewportSize.width / 2 - (container?.x ?? 0)) / scale,
      y: (viewportSize.height / 2 - (container?.y ?? 0)) / scale,
    };
  };

  const attachInteractionHandlers = (
    canvas: HTMLCanvasElement,
    app: PixiApplication,
  ) => {
    cleanupRef.current?.();
    canvas.style.touchAction = "none";
    const stage = app.stage;
    stage.eventMode = "static";
    stage.hitArea = app.screen;

    const handlePointerDown = (event: FederatedPointerEvent) => {
      if ((!isGMRef.current && event.pointerType === "touch") || event.button !== 0) {
        return;
      }
      const activeTemplateId = placementTemplateIdRef.current;
      if (isGMRef.current && activeTemplateId) {
        event.stopPropagation();
        const container = containerRef.current;
        if (!container) {
          return;
        }
        const worldPosition = event.getLocalPosition(container);
        addTokenInstanceRef.current(
          activeTemplateId,
          worldPosition.x,
          worldPosition.y,
        );
        posthogRef.current.capture(ANALYTICS_EVENTS.TokenInstancePlaced);
        return;
      }
      panStateRef.current.dragging = true;
      panStateRef.current.pointerId = event.pointerId;
      panStateRef.current.lastX = event.global.x;
      panStateRef.current.lastY = event.global.y;
    };

    const handlePointerMove = (event: FederatedPointerEvent) => {
      const state = panStateRef.current;
      const container = containerRef.current;
      if (
        !state.dragging ||
        state.pointerId !== event.pointerId ||
        !container
      ) {
        return;
      }
      container.position.set(
        container.x + (event.global.x - state.lastX),
        container.y + (event.global.y - state.lastY),
      );
      state.lastX = event.global.x;
      state.lastY = event.global.y;
    };

    const handlePointerUp = (event: FederatedPointerEvent) => {
      if (panStateRef.current.pointerId !== event.pointerId) {
        return;
      }
      panStateRef.current.dragging = false;
      panStateRef.current.pointerId = null;
    };

    const handleWheel = (event: WheelEvent) => {
      event.preventDefault();
      const container = containerRef.current;
      if (!container) {
        return;
      }
      const currentScale = container.scale.x;
      const nextScale = (isGMRef.current ? clampScale : clampPlayerScale)(
        currentScale * (event.deltaY < 0 ? ZOOM_STEP : 1 / ZOOM_STEP),
      );
      if (nextScale === currentScale) {
        return;
      }
      const worldX = (event.offsetX - container.x) / currentScale;
      const worldY = (event.offsetY - container.y) / currentScale;
      container.scale.set(nextScale);
      container.position.set(
        event.offsetX - worldX * nextScale,
        event.offsetY - worldY * nextScale,
      );
    };

    const cleanupTouch = attachPlayerTouchNavigation(
      stage, () => containerRef.current, clampPlayerScale, () => !isGMRef.current,
    );
    const preventContextMenu = (event: Event) => event.preventDefault();
    stage.on("pointerdown", handlePointerDown);
    stage.on("pointermove", handlePointerMove);
    stage.on("pointerup", handlePointerUp);
    stage.on("pointerupoutside", handlePointerUp);
    stage.on("pointerleave", handlePointerUp);
    canvas.addEventListener("wheel", handleWheel, { passive: false });
    canvas.addEventListener("contextmenu", preventContextMenu);

    cleanupRef.current = () => {
      cleanupTouch();
      stage.off("pointerdown", handlePointerDown);
      stage.off("pointermove", handlePointerMove);
      stage.off("pointerup", handlePointerUp);
      stage.off("pointerupoutside", handlePointerUp);
      stage.off("pointerleave", handlePointerUp);
      canvas.removeEventListener("wheel", handleWheel);
      canvas.removeEventListener("contextmenu", preventContextMenu);
    };
  };

  useEffect(() => {
    return () => {
      cleanupRef.current?.();
      cleanupRef.current = null;
    };
  }, []);

  const handleAppInit = (app: PixiApplication) => {
    appRef.current = app;
    renderOnChange(app);
    const canvas = getCanvasFromApp(app);
    if (canvas) {
      attachInteractionHandlers(canvas, app);
    }
  };

  useEffect(() => {
    const app = appRef.current;
    if (!app?.renderer) {
      return;
    }
    app.renderer.resize(viewportSize.width, viewportSize.height);
    app.stage.hitArea = app.screen;
  }, [viewportSize.width, viewportSize.height]);

  return {
    appRef,
    containerRef,
    attachContainer,
    getViewportCenterWorld,
    fitMap,
    zoomMap,
    handleAppInit,
  };
}
