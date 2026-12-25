import { AppSettingsDialog } from "@/components/organisms/AppSettingsDialog";
import { analyticsOperationGuard } from "@/lib/analyticsOperation";
import { FeedbackButton } from "@/components/atoms/FeedbackButton";
import { useAnalyticsView } from "@/lib/hooks/useAnalyticsView";
import { errorCategory } from "@/lib/analytics";
import { EffectRelease } from "@/components/organisms/EffectRelease/EffectRelease";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useBlocker, useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { useMutation, useQuery } from "convex/react";
import { SignInButton, useUser } from "@clerk/react";
import { usePostHog } from "@posthog/react";
import {
  ArrowLeft,
  BookOpen,
  Loader2,
  LogIn,
  Save,
  PanelsTopLeft,
  MoreHorizontal,
  Sparkles,
  Eye,
  SlidersHorizontal,
  RotateCcw,
} from "lucide-react";
import { toast } from "sonner";

import { api } from "../../../../../convex/_generated/api";
import type { Doc, Id } from "../../../../../convex/_generated/dataModel";
import { EffectParamFields } from "@/components/molecules/EffectParamFields";
import { type ScriptPreviewResult } from "@/components/organisms/EffectPreview";
import { PreviewStage, type PreviewSession } from "@/components/organisms/EffectPreview/PreviewStage";
import type { PreviewHandle } from "@/components/organisms/EffectPreview/EffectPreview";
import { useUploadThing } from "@/utils/uploadthing";
import { PlaceEffectButton } from "@/components/molecules/PlaceEffectButton/PlaceEffectButton";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { TemplatePicker } from "./TemplatePicker";
import { PreviewStatus } from "./PreviewStatus";
import { editorLanguage } from "./editorLanguage";
import { previewSaveBlocker } from "./previewValidation";
import { useWorkbenchLayout } from "../../hooks/useWorkbenchLayout";
import type { Entry } from "../CodeEditor/authoringReference";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { EFFECT_CATEGORIES } from "@shared/effects";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
} from "@/components/ui/resizable";
import { useWorkbenchMedia } from "../../hooks/useWorkbenchMedia";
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
import { ANALYTICS_EVENTS } from "@/lib/analytics";
import { shaderCompatibilityDiagnostics } from "@/lib/effects/compatibility";
import { describeMutationError } from "@/lib/effects/errors";
import type {
  CompiledEffect,
  EffectDiagnostic,
} from "@/lib/effects/effectRegistry";
import {
  effectEditorPath,
  EFFECT_LIBRARY_PATH,
  sanitizeReturnTo,
} from "@/lib/effects/routes";
import { lintScriptSource } from "@/lib/effects/scriptContract";
import {
  compileTypeScript,
  typedScriptStarter,
} from "../CodeEditor/typescriptCompiler";
import {
  lintAuthorSource,
  type EffectBackend,
  type EffectSourceLanguage,
  type ShaderLanguage,
} from "@/lib/effects/shaderContract";
import { cn } from "@/lib/utils";
import {
  coerceParamValues,
  defaultParamValues,
  EFFECT_LIMITS,
  type EffectBlend,
  type EffectCoverage,
  type EffectDefinition,
  type EffectKind,
  type EffectParamValues,
} from "@shared/effects";

import {
  CodeEditor,
  type CodeEditorHandle,
} from "@/pages/EffectEditorPage/components/CodeEditor";
import { ContractReference } from "@/pages/EffectEditorPage/components/ContractReference";
import {
  DiagnosticsPanel,
  type CompileStatus,
} from "@/pages/EffectEditorPage/components/DiagnosticsPanel";
import { ParamsEditor } from "@/pages/EffectEditorPage/components/ParamsEditor";
import {
  useEffectDraft,
  newEffectDraft,
  readRecoveredDraft,
  draftFromDefinition,
  type EffectDraft,
} from "@/pages/EffectEditorPage/hooks/useEffectDraft";

/** Where a save goes. */
export type EditorTarget =
  | { kind: "new" }
  | {
      kind: "existing";
      effectId: Id<"effects">;
      version: number;
      latestVersion: number;
      publishedVersion?: number;
      visibility: Doc<"effects">["visibility"];
      /** Owners append versions; everyone else saves a private copy. */
      isOwner: boolean;
    };

interface Props {
  initialDraft: EffectDraft;
  target: EditorTarget;
  /** Scene path to return to, or null when the editor was opened directly. */
  returnTo: string | null;
  /** Convex-authenticated (not just Clerk). Saving is disabled until this is true. */
  signedIn: boolean;
}

const PREVIEW_DEBOUNCE_MS = 350;

function useDebouncedValue<T>(value: T, delayMs: number): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = window.setTimeout(() => setDebounced(value), delayMs);
    return () => window.clearTimeout(timer);
  }, [value, delayMs]);
  return debounced;
}

/** Identity of the compiled programs; anything else in the definition does not trigger a recompile. */
function sourceKeyOf(definition: EffectDefinition): string {
  return `${definition.kind}\u0000${definition.wgsl}\u0000${definition.glsl ?? ""}\u0000${definition.script ?? ""}`;
}

function lintDiagnostics(
  language: ShaderLanguage,
  source: string,
): EffectDiagnostic[] {
  return lintAuthorSource(language, source).map((token) => ({
    severity: "error",
    message: `\`${token.token}\`: ${token.reason}`,
    line: token.line,
    language,
  }));
}


interface CompileRecord {
  sourceKey: string;
  result: CompiledEffect;
  backend: EffectBackend;
}

interface ScriptRunRecord {
  sourceKey: string;
  result: ScriptPreviewResult;
}

/** React Compiler skips the whole editor when a try/catch inside it holds a condition. */
async function attempt(run: () => Promise<void>, onError: (error: unknown) => void): Promise<void> {
  try {
    await run();
  } catch (error) {
    onError(error);
  }
}

function sameEntry(a: Entry | null, b: Entry | null): boolean {
  return a?.signature === b?.signature && a?.description === b?.description;
}

export function EffectEditor({
  initialDraft,
  target,
  returnTo,
  signedIn,
}: Props) {
  const navigate = useNavigate();
  const { isSignedIn: clerkSignedIn, user } = useUser();
  const location = useLocation();
  const handedView = (location.state as { workbench?: { account: string; preview?: PreviewSession; activeTab: EffectSourceLanguage; inspectorTab: string; previewValues: EffectParamValues; release: boolean } } | null)?.workbench;
  const currentAccount = user?.id ?? "anonymous";
  const view = handedView?.account === currentAccount ? handedView : undefined;
  const previewSession = useRef<PreviewSession | undefined>(view?.preview);
  const rememberPreview = useCallback((session: PreviewSession) => { previewSession.current = session; }, []);
  const [searchParams] = useSearchParams();
  const browseFrom = sanitizeReturnTo(searchParams.get("browseFrom"));
  const posthog = usePostHog();
  const releasePolicy = useQuery(api.effects.releasePolicy);
  const createEffect = useMutation(api.effects.createEffect);
  const saveVersion = useMutation(api.effects.saveVersion);

  const recoveryKey = `workshop:draft:v2:${user?.id ?? "anonymous"}:${target.kind === "new" ? "new" : `${target.effectId}@${target.version}`}`;
  const {
    draft,
    definition,
    issues,
    dirty,
    recoveryStatus,
    recovered, recoveryCandidate, resolveRecovery,
    patch,
    setParams,
    reset,
  } = useEffectDraft(initialDraft, recoveryKey);
  const captureRef = useRef<PreviewHandle | null>(null);
  const { startUpload } = useUploadThing("imageUploader", {
    onUploadError: (error) => {
      toast.error(`Thumbnail not uploaded: ${error.message}`);
    },
  });
  const kindDrafts = useRef<Partial<Record<EffectKind, EffectDraft>>>({});
  const [mobilePanel, setMobilePanel] = useState("code");
  const { isDesktop, isReferenceBeside } = useWorkbenchMedia();
  const {
    initial: initialLayout,
    saved: desktopLayoutRef,
    refs: {
      workbench: workbenchRef,
      diagnostics: diagnosticsRef,
      reference: referenceRef,
      inspector: inspectorRef,
    },
    remember,
    applyPreset,
    reset: resetLayout,
  } = useWorkbenchLayout();
  const [referenceContext, setReferenceContext] = useState<Entry | null>(null);
  const handleContextChange = useCallback(
    (entry: Entry | null) =>
      setReferenceContext((current) => (sameEntry(current, entry) ? current : entry)),
    [],
  );
  useLayoutEffect(() => {
    workbenchRef.current?.setLayout(
      isDesktop
        ? desktopLayoutRef.current.workbench
        : {
            source: mobilePanel === "code" ? 100 : 0,
            preview: mobilePanel === "preview" ? 100 : 0,
          },
    );
  }, [isDesktop, mobilePanel, workbenchRef, desktopLayoutRef]);
  const [inspectorTab, setInspectorTab] = useState(view?.inspectorTab ?? "controls");
  const [showDiagnostics, setShowDiagnostics] = useState(false);
  const [dismissedDiagnostics, setDismissedDiagnostics] = useState<
    string | null
  >(null);
  const [showTemplates, setShowTemplates] = useState(
    target.kind === "new" && !dirty && !recoveryCandidate,
  );

  const [selectedTab, setSelectedTab] = useState<EffectSourceLanguage>(
    view?.activeTab ?? "wgsl",
  );
  const activeTab = editorLanguage(draft, selectedTab);
  const [showReference, setShowReference] = useState(false);
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const [backend, setBackend] = useState<EffectBackend | null>(null);
  const [checks, setChecks] = useState<Partial<Record<EffectBackend, CompileRecord>>>({});
  const [unavailable, setUnavailable] = useState<Partial<Record<EffectBackend, boolean>>>({});
  const [compile, setCompile] = useState<CompileRecord | null>(null);
  const [scriptRun, setScriptRun] = useState<ScriptRunRecord | null>(null);
  const [previewValues, setPreviewValues] = useState<EffectParamValues>(() =>
    view?.previewValues ?? defaultParamValues(draft.params),
  );

  const [sessionAccount, setSessionAccount] = useState(currentAccount);
  if (sessionAccount !== currentAccount) {
    setSessionAccount(currentAccount);
    if (sessionAccount !== "anonymous") {
      setSelectedTab("wgsl");
      setPreviewValues(defaultParamValues(initialDraft.params));
      setInspectorTab("controls");
      setChecks({}); setCompile(null); setScriptRun(null);
    }
  }

  const wgslEditorRef = useRef<CodeEditorHandle>(null);
  const glslEditorRef = useRef<CodeEditorHandle>(null);
  const jsEditorRef = useRef<CodeEditorHandle>(null);
  const editorRefFor = (language: EffectSourceLanguage) => {
    switch (language) {
      case "wgsl":
        return wgslEditorRef;
      case "glsl":
        return glslEditorRef;
      case "js":
      case "ts":
        return jsEditorRef;
      default: {
        const exhaustive: never = language;
        throw new Error(`Unhandled source language: ${String(exhaustive)}`);
      }
    }
  };

  const isScript = draft.kind === "script";
  const scriptLanguage = draft.scriptLanguage;
  const typeScriptDiagnostics = useMemo(
    () =>
      isScript && scriptLanguage === "ts"
        ? compileTypeScript(draft.typescript).diagnostics
        : [],
    [isScript, scriptLanguage, draft.typescript],
  );
  const handleScriptLanguageChange = (language: "js" | "ts") => {
    patch({
      scriptLanguage: language,
      ...(language === "ts" && !draft.typescriptInitialized
        ? {
            typescript: typedScriptStarter(draft.script),
            typescriptInitialized: true,
          }
        : {}),
    });
    setSelectedTab(language);
  };
  const blocker = useBlocker(dirty && !saving);
  useEffect(() => {
    if (blocker.state === "blocked") {
      if (
        window.confirm(
          "Leave this editor? Your draft is kept locally for recovery.",
        )
      )
        blocker.proceed();
      else blocker.reset();
    }
  }, [blocker]);

  // ---------------------------------------------------------------------------
  // Analytics + unsaved-changes guard
  // ---------------------------------------------------------------------------
  const analyticsMode = target.kind === "new" ? "new" : target.isOwner ? "edit" : "remix";
  const analyticsTarget = target.kind === "existing" ? target.effectId : "new";
  useAnalyticsView(ANALYTICS_EVENTS.EffectEditorOpened, analyticsTarget, { mode: analyticsMode, effect_id: analyticsTarget, effect_kind: draft.kind });
  useAnalyticsView(ANALYTICS_EVENTS.EffectRemixStarted, analyticsTarget, { effect_id: analyticsTarget, effect_kind: draft.kind }, analyticsMode === "remix");

  useEffect(() => {
    if (!dirty) return;
    const handler = (event: BeforeUnloadEvent) => {
      event.preventDefault();
    };
    window.addEventListener("beforeunload", handler);
    return () => window.removeEventListener("beforeunload", handler);
  }, [dirty]);

  // ---------------------------------------------------------------------------
  // Preview + diagnostics
  // ---------------------------------------------------------------------------
  const debouncedDefinition = useDebouncedValue(
    definition,
    PREVIEW_DEBOUNCE_MS,
  );
  const debouncedRef = useRef(debouncedDefinition);
  useLayoutEffect(() => {
    debouncedRef.current = debouncedDefinition;
  }, [debouncedDefinition]);

  const handleCompiled = useCallback(
    (result: CompiledEffect, compiledOn: EffectBackend) => {
      // The preview drops stale results itself, so what it reports is always for the current debounced source.
      setChecks(current => ({ ...current, [compiledOn]: { sourceKey: sourceKeyOf(debouncedRef.current), result, backend: compiledOn } }));
      setCompile({
        sourceKey: sourceKeyOf(debouncedRef.current),
        result,
        backend: compiledOn,
      });
    },
    [],
  );

  const handleScript = useCallback((result: ScriptPreviewResult) => {
    setScriptRun({ sourceKey: sourceKeyOf(debouncedRef.current), result });
  }, []);

  const debouncedKind = debouncedDefinition.kind;

  const lint = useMemo(() => {
    switch (debouncedKind) {
      case "shader":
        return {
          wgsl: lintDiagnostics("wgsl", debouncedDefinition.wgsl),
          glsl: debouncedDefinition.glsl
            ? lintDiagnostics("glsl", debouncedDefinition.glsl)
            : [],
          js: [] as EffectDiagnostic[],
        };
      case "script":
        return {
          wgsl: [],
          glsl: [],
          js: lintScriptSource(debouncedDefinition.script ?? ""),
        };
      default: {
        const exhaustive: never = debouncedKind;
        throw new Error(`Unhandled effect kind: ${String(exhaustive)}`);
      }
    }
  }, [
    debouncedKind,
    debouncedDefinition.wgsl,
    debouncedDefinition.glsl,
    debouncedDefinition.script,
  ]);

  const debouncedSourceKey = sourceKeyOf(debouncedDefinition);
  const compileCurrent =
    compile !== null && compile.sourceKey === debouncedSourceKey;
  const scriptCurrent =
    scriptRun !== null && scriptRun.sourceKey === debouncedSourceKey;

  const compileStatus = useMemo<CompileStatus>(() => {
    if (backend === null) return { kind: "idle" };
    switch (debouncedKind) {
      case "shader": {
        if (!compileCurrent || compile === null) return { kind: "compiling" };
        switch (compile.result.status) {
          case "ok":
            return { kind: "ok", backend: compile.backend };
          case "missing-program":
            return { kind: "missing-program", backend: compile.backend };
          case "error":
            return { kind: "error", backend: compile.backend };
          default: {
            const exhaustive: never = compile.result;
            throw new Error(`Unhandled compile result: ${String(exhaustive)}`);
          }
        }
      }
      case "script": {
        if (!scriptCurrent || scriptRun === null) return { kind: "running" };
        switch (scriptRun.result.status) {
          case "ok":
            return { kind: "script-ok", elapsedMs: scriptRun.result.elapsedMs };
          case "error":
            return { kind: "script-error" };
          default: {
            const exhaustive: never = scriptRun.result;
            throw new Error(`Unhandled script result: ${String(exhaustive)}`);
          }
        }
      }
      default: {
        const exhaustive: never = debouncedKind;
        throw new Error(`Unhandled effect kind: ${String(exhaustive)}`);
      }
    }
  }, [
    backend,
    debouncedKind,
    compile,
    compileCurrent,
    scriptRun,
    scriptCurrent,
  ]);

  const compileDiagnostics = useMemo<EffectDiagnostic[]>(() => {
    switch (debouncedKind) {
      case "shader": {
        if (!compileCurrent || compile === null) return [];
        switch (compile.result.status) {
          case "ok":
            return compile.result.warnings;
          case "error":
            return compile.result.diagnostics;
          case "missing-program":
            return []; // One shared compatibility notice below covers this state.
          default: {
            const exhaustive: never = compile.result;
            throw new Error(`Unhandled compile result: ${String(exhaustive)}`);
          }
        }
      }
      case "script": {
        if (!scriptCurrent || scriptRun === null) return [];
        switch (scriptRun.result.status) {
          case "ok":
            return scriptRun.result.warnings;
          case "error":
            return scriptRun.result.diagnostics;
          default: {
            const exhaustive: never = scriptRun.result;
            throw new Error(`Unhandled script result: ${String(exhaustive)}`);
          }
        }
      }
      default: {
        const exhaustive: never = debouncedKind;
        throw new Error(`Unhandled effect kind: ${String(exhaustive)}`);
      }
    }
  }, [debouncedKind, compile, compileCurrent, scriptRun, scriptCurrent]);

  const compatibilityDiagnostics = useMemo(
    () => shaderCompatibilityDiagnostics(debouncedDefinition, backend),
    [debouncedDefinition, backend],
  );

  const allDiagnostics = useMemo(
    () =>
      (typeScriptDiagnostics.length
        ? typeScriptDiagnostics
        : [
            ...lint.wgsl,
            ...lint.glsl,
            ...lint.js,
            ...compileDiagnostics,
            ...compatibilityDiagnostics,
          ]
      ).map(
        (diagnostic): EffectDiagnostic =>
          diagnostic.language === "js" && isScript && scriptLanguage === "ts"
            ? { ...diagnostic, language: "ts" }
            : diagnostic,
      ),
    [
      lint,
      compileDiagnostics,
      compatibilityDiagnostics,
      typeScriptDiagnostics,
      isScript,
      scriptLanguage,
    ],
  );

  const diagnosticsFor = useCallback(
    (language: EffectSourceLanguage) =>
      allDiagnostics.filter((diagnostic) => diagnostic.language === language),
    [allDiagnostics],
  );
  const wgslDiagnostics = useMemo(
    () => diagnosticsFor("wgsl"),
    [diagnosticsFor],
  );
  const glslDiagnostics = useMemo(
    () => diagnosticsFor("glsl"),
    [diagnosticsFor],
  );
  const jsDiagnostics = useMemo(
    () => diagnosticsFor(scriptLanguage),
    [diagnosticsFor, scriptLanguage],
  );

  const revealDiagnostic = useCallback((diagnostic: EffectDiagnostic) => {
    if (diagnostic.line === null) return;
    setSelectedTab(diagnostic.language);
    const ref = editorRefFor(diagnostic.language);
    // The target editor may have been hidden this frame; let it lay out before scrolling.
    requestAnimationFrame(() => ref.current?.revealLine(diagnostic.line ?? 1));
  }, []);

  const handleKindChange = (kind: EffectKind) => {
    if (kind === draft.kind) return;
    kindDrafts.current[draft.kind] = draft;
    patch(
      kindDrafts.current[kind] ??
        readRecoveredDraft(`${recoveryKey}:${kind}`) ??
        newEffectDraft(kind),
    );
    setSelectedTab("wgsl");
  };

  // ---------------------------------------------------------------------------
  // Preview params follow the declared params
  // ---------------------------------------------------------------------------
  const coercedPreviewValues = useMemo(
    () => coerceParamValues(draft.params, previewValues),
    [draft.params, previewValues],
  );

  // ---------------------------------------------------------------------------
  // Save
  // ---------------------------------------------------------------------------
  const pendingPreview = sourceKeyOf(definition) !== debouncedSourceKey;
  const hasLintErrors =
    lint.wgsl.length > 0 || lint.glsl.length > 0 || lint.js.length > 0;
  const compileFailed =
    typeScriptDiagnostics.length > 0 ||
    compileStatus.kind === "error" ||
    compileStatus.kind === "script-error";
  const diagnosticKey = JSON.stringify(allDiagnostics);
  const diagnosticsOpen =
    showDiagnostics ||
    (compileFailed && dismissedDiagnostics !== diagnosticKey);
  const previewBlocker = previewSaveBlocker(compileStatus, pendingPreview, isScript, typeScriptDiagnostics.length > 0);

  let saveBlocker: string | null = null;
  if (!signedIn)
    saveBlocker = clerkSignedIn
      ? "Your account is signed in, but the save service is not connected yet. Your local draft is still available."
      : "Sign in to save effects.";
  else if (issues.size > 0)
    saveBlocker = issues.values().next().value ?? "Fix the highlighted fields.";
  else if (hasLintErrors)
    saveBlocker = "Fix the problems listed under the code first.";
  else if (previewBlocker)
    saveBlocker = previewBlocker;
  else if (target.kind === "existing" && target.isOwner && !dirty)
    saveBlocker = "No changes since the last version.";

  const canSave = saveBlocker === null && !saving;
  const blockerCategory = !signedIn ? "authentication" : issues.size > 0 ? "validation" : hasLintErrors ? "lint" : previewBlocker ? "preview" : saveBlocker ? "unchanged" : "none";
  useAnalyticsView(ANALYTICS_EVENTS.EffectEditorStatusChanged, `${analyticsTarget}:${compileStatus.kind}:${blockerCategory}:${backend}`,
    { effect_id: analyticsTarget, effect_kind: draft.kind, mode: analyticsMode, status: compileStatus.kind, blocker: blockerCategory, backend },
    !["idle", "compiling", "running"].includes(compileStatus.kind));


  const saveLabel = (() => {
    if (target.kind === "new") return "Save effect";
    if (!target.isOwner) return "Save as my copy";
    return `Save as v${target.latestVersion + 1}`;
  })();

  const handleSave = async (release = false) => {
    if (savingRef.current) return;
    if (!canSave) {
      if (saveBlocker) toast.error(saveBlocker);
      return;
    }
    savingRef.current = true;
    setSaving(true);
    const measurableSave = analyticsOperationGuard();
    const saveContext = { attempt_id: crypto.randomUUID(), effect_kind: draft.kind, mode: analyticsMode };
    posthog.capture(ANALYTICS_EVENTS.EffectSaveStarted, saveContext);
    await attempt(async () => {
      const savedDefinition = { ...definition };
      await attempt(async () => {
        const blob = definition.kind === "script" ? await captureRef.current?.capture() : null;
        if (blob) {
          let timeout: ReturnType<typeof setTimeout> | undefined;
          const uploaded = await Promise.race([
            startUpload([
              new File([blob], "effect-preview.png", { type: "image/png" }),
            ]),
            new Promise<never>((_, reject) => {
              timeout = setTimeout(
                () => reject(new Error("Thumbnail upload timed out")),
                12_000,
              );
            }),
          ]).finally(() => clearTimeout(timeout));
          const file = uploaded?.[0];
          if (file)
            Object.assign(savedDefinition, {
              thumbnailUrl: file.ufsUrl,
              thumbnailKey: file.key,
            });
        }
      }, () => {
        toast("Effect will be saved without a new thumbnail.");
      });
      if (target.kind === "existing" && target.isOwner) {
        const { version } = await saveVersion({
          effectId: target.effectId,
          definition: savedDefinition,
        });
        reset(draftFromDefinition(savedDefinition));
        toast.success(`Saved ${definition.name} as v${version}`);
        if (measurableSave()) posthog.capture(ANALYTICS_EVENTS.EffectVersionSaved, {
          ...saveContext,
          effect_id: target.effectId,
          version,
          mode: "edit",
        });
        navigate(
          effectEditorPath(
            target.effectId,
            version,
            returnTo ?? undefined,
            browseFrom ?? undefined,
          ),
          { replace: true, state: { workbench: { account: user?.id ?? "anonymous", preview: previewSession.current, activeTab, inspectorTab, previewValues, release } } },
        );
      } else {
        if (savedDefinition.kind === "shader") {
          delete savedDefinition.thumbnailUrl;
          delete savedDefinition.thumbnailKey;
        }
        if (target.kind === "existing") {
          savedDefinition.source = {
            effectId: target.effectId,
            version: target.version,
          };
        }
        const { effectId, version } = await createEffect({
          definition: savedDefinition,
        });
        reset(draftFromDefinition(savedDefinition));
        toast.success(
          target.kind === "new"
            ? `Created ${definition.name}`
            : `Saved a private copy of ${definition.name}`,
        );
        if (measurableSave()) posthog.capture(ANALYTICS_EVENTS.EffectVersionSaved, {
          ...saveContext,
          effect_id: effectId,
          version,
          mode: target.kind === "new" ? "new" : "remix",
        });
        navigate(
          effectEditorPath(
            effectId,
            version,
            returnTo ?? undefined,
            browseFrom ?? undefined,
          ),
          {
            replace: true,
            state: { workbench: { account: user?.id ?? "anonymous", preview: previewSession.current, activeTab, inspectorTab, previewValues, release } },
          },
        );
      }
    }, (error) => {
      if (measurableSave()) posthog.capture(ANALYTICS_EVENTS.EffectSaveFailed, { ...saveContext, error_category: errorCategory(error) });
      toast.error(describeMutationError(error, "Could not save the effect"));
    }).finally(() => {
      savingRef.current = false;
      setSaving(false);
    });
  };

  const handleBack = () =>
    navigate(browseFrom ?? returnTo ?? EFFECT_LIBRARY_PATH);
  const saveFromKeyboard = useEffectEvent(() => {
    void handleSave();
  });
  useEffect(() => {
    const handleKey = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") {
        event.preventDefault();
        saveFromKeyboard();
      }
    };
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, []);

  // ---------------------------------------------------------------------------
  // Render
  // ---------------------------------------------------------------------------
  const nameIssue = issues.get("name");
  const descriptionIssue = issues.get("description");
  const sourceIssue = isScript
    ? issues.get(scriptLanguage === "ts" ? "typescript" : "script")
    : issues.get("wgsl");

  const sceneActions =
    target.kind === "existing" ? (
      <div className="flex items-start gap-2">
        <PlaceEffectButton
          size="sm"
          item={{
            kind: "effect",
            effectId: target.effectId,
            version: target.version,
            name: draft.name,
            params: coercedPreviewValues,
          }}
          returnTo={returnTo}
          disabled={dirty}
        />
        {target.isOwner && target.visibility !== "hidden" && !dirty ? (
          <EffectRelease key={`${target.effectId}:${target.version}`} effectId={target.effectId} version={target.version} definition={definition} defaultOpen={view?.release} showStatus={!isDesktop} />
        ) : null}
      </div>
    ) : null;
  return (
    <div className="mobile-page effect-editor workshop-studio bg-background text-foreground flex h-dvh flex-col">
      <header className="flex min-h-14 shrink-0 flex-wrap items-center gap-2 border-b px-3 py-2">
        <FeedbackButton surface="effect_editor" />
        <AppSettingsDialog mobileFriendly />
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={handleBack}
          aria-label="Back"
          className="px-2"
        >
          <ArrowLeft className="mr-1 h-4 w-4" />
          <span className="hidden sm:inline">Back</span>
        </Button>

        <div className="flex min-w-0 flex-1 items-center gap-2">
          <Input
            value={draft.name}
            onChange={(event) => patch({ name: event.target.value })}
            maxLength={EFFECT_LIMITS.maxNameLength}
            aria-label="Effect name"
            aria-invalid={Boolean(nameIssue)}
            className="h-9 min-w-20 max-w-xs font-medium"
            placeholder="Effect name"
          />
          {target.kind === "existing" ? (
            <Badge
              variant="secondary"
              className="hidden font-mono sm:inline-flex"
            >
              v{target.version}
              {target.version !== target.latestVersion
                ? ` of ${target.latestVersion}`
                : ""}
            </Badge>
          ) : (
            <Badge variant="secondary" className="hidden sm:inline-flex">
              New
            </Badge>
          )}
          {target.kind === "existing" ? (
            <Badge
              variant={target.visibility === "public" ? "default" : "outline"}
              className="hidden capitalize lg:inline-flex"
            >
              {target.visibility}
            </Badge>
          ) : null}
          {target.kind === "existing" && !target.isOwner ? (
            <Badge
              variant="outline"
              className="hidden xl:inline-flex"
              title="Saving creates a private copy. The original stays unchanged."
            >
              Remix
            </Badge>
          ) : null}
          <span
            className="hidden min-w-32 text-[11px] leading-tight text-muted-foreground sm:block"
            title={
              recoveryStatus === "saved"
                ? (recovered ? "Recovered draft. Save a version to use these changes in scenes." : "Backed up on this device.")
                : recoveryStatus === "unavailable"
                  ? "Browser storage is unavailable. Keep this page open until you save a version."
                  : "Updating the recovery copy on this device."
            }
          >
            {dirty
              ? "Unsaved version"
              : target.kind === "new"
                ? "New draft"
                : `Saved v${target.latestVersion}${target.visibility === "public" ? ` · Public v${target.publishedVersion ?? target.latestVersion}` : " · Private"}`}
            <span
              className={cn(
                "mt-0.5 block",
                recoveryStatus === "unavailable" &&
                  "text-warning",
              )}
            >
              {recoveryStatus === "saved"
                ? (recovered ? "Recovered draft" : "Backed up locally")
                : recoveryStatus === "unavailable"
                  ? "Local recovery unavailable"
                  : "Backing up draft…"}
            </span>
          </span>
        </div>

        <div className="flex flex-wrap items-start gap-2">
          {signedIn && canSave && (target.kind === "new" || (target.isOwner && target.visibility !== "hidden")) && <Button size="sm" variant="outline" disabled={saving} onClick={() => void handleSave(true)}>Save and release</Button>}
          {sceneActions &&
            (isDesktop ? (
              sceneActions
            ) : (
              <Popover>
                <PopoverTrigger asChild>
                  <Button
                    variant="ghost"
                    size="icon"
                    className="size-8"
                    aria-label="Scene actions"
                  >
                    <MoreHorizontal className="size-4" />
                  </Button>
                </PopoverTrigger>
                <PopoverContent align="end" className="mobile-page w-auto max-w-[calc(100vw-2rem)]">
                  <p className="mb-2 text-xs text-muted-foreground">
                    Saved version actions
                  </p>
                  {sceneActions}
                </PopoverContent>
              </Popover>
            ))}
          {!signedIn && !clerkSignedIn ? (
            <SignInButton mode="modal">
              <Button size="sm" className="workshop-primary">
                <LogIn className="size-3.5" />
                <span className="sm:hidden">Sign in</span>
                <span className="hidden sm:inline">Sign in to save</span>
              </Button>
            </SignInButton>
          ) : (
            <TooltipProvider>
              <Tooltip>
                <TooltipTrigger asChild>
                  {/* Disabled buttons swallow pointer events; the span keeps the tooltip reachable. */}
                  <span tabIndex={canSave ? -1 : 0}>
                    <Button
                      type="button"
                      size="sm"
                      onClick={() => void handleSave()}
                      className="workshop-primary"
                      disabled={!canSave}
                      aria-label={
                        !signedIn && clerkSignedIn
                          ? "Save unavailable"
                          : saveLabel
                      }
                    >
                      {saving ? (
                        <Loader2 className="mr-1 h-4 w-4 animate-spin" />
                      ) : (
                        <Save className="mr-1 h-4 w-4" />
                      )}
                      <span className="sm:hidden">Save</span>
                      <span className="hidden sm:inline">
                        {!signedIn && clerkSignedIn
                          ? "Save unavailable"
                          : saveLabel}
                      </span>
                    </Button>
                  </span>
                </TooltipTrigger>
                {saveBlocker ? (
                  <TooltipContent>{saveBlocker}</TooltipContent>
                ) : null}
              </Tooltip>
            </TooltipProvider>
          )}
        </div>
        <div className="order-last flex w-full items-center justify-between gap-2 text-[10px] text-muted-foreground sm:hidden">
          <span>
            {target.kind === "existing"
              ? `v${target.version} · ${target.visibility}${!target.isOwner ? " · Remix" : ""}`
              : "New effect"}
            {dirty ? " · Unsaved" : ""}
          </span>
          <span
            className={recoveryStatus === "unavailable" ? "text-warning" : ""}
          >
            {recoveryStatus === "saved"
              ? (recovered ? "Recovered draft" : "Backed up locally")
              : recoveryStatus === "unavailable"
                ? "Local recovery unavailable"
                : "Backing up draft…"}
          </span>
        </div>
      </header>

      {target.kind === "existing" && target.isOwner && target.visibility === "public" && releasePolicy?.enabled === false && <p className="border-b bg-amber-500/10 px-4 py-2 text-xs" role="status">Version releases are not enabled yet. Saving changes updates this effect’s public listing.</p>}
      <Dialog open={Boolean(recoveryCandidate)} onOpenChange={() => {}}>
        <DialogContent><DialogHeader><DialogTitle>Recover your unfinished draft?</DialogTitle><DialogDescription>A local draft differs from this saved version. Restore it to continue, or discard it and use the saved version.</DialogDescription></DialogHeader>
          <Button onClick={() => resolveRecovery(true)}>Restore draft</Button><Button variant="outline" onClick={() => resolveRecovery(false)}>Discard local draft</Button>
        </DialogContent>
      </Dialog>
      <TemplatePicker
        open={showTemplates}
        onOpenChange={setShowTemplates}
        dirty={dirty}
        onChoose={(next, name) => {
          patch(next);
          setPreviewValues(defaultParamValues(next.params));
          setReferenceContext(null);
          setSelectedTab(next.kind === "script" ? next.scriptLanguage : "wgsl");
          setShowTemplates(false);
          posthog.capture(ANALYTICS_EVENTS.EffectTemplateSelected, {
            template: name,
            language: next.kind === "script" ? next.scriptLanguage : "wgsl",
          });
        }}
      />
      <div className="flex shrink-0 items-center justify-between border-b px-2 py-1.5 lg:hidden">
        <div className="flex gap-1">
          {["code", "preview"].map((panel) => (
            <Button
              key={panel}
              size="sm"
              variant={mobilePanel === panel ? "secondary" : "ghost"}
              aria-pressed={mobilePanel === panel}
              aria-label={panel === "code" ? "Code" : "Preview & controls"}
              onClick={() => setMobilePanel(panel)}
            >
              {panel === "code" ? "Code" : <><span className="sm:hidden">Preview</span><span className="hidden sm:inline">Preview & controls</span></>}
            </Button>
          ))}
        </div>
        <Button
          size="sm"
          variant="ghost"
          onClick={() => setShowTemplates(true)}
        >
          <Sparkles className="size-4" />
          Starters
        </Button>
      </div>
      <ResizablePanelGroup
        id="effect-workbench"
        orientation="horizontal"
        groupRef={workbenchRef}
        disabled={!isDesktop}
        className="flex-1"
        onLayoutChanged={isDesktop ? remember("workbench") : undefined}
      >
        {/* Code column */}
        <ResizablePanel
          id="source"
          defaultSize={`${initialLayout.workbench.source}%`}
          minSize={isDesktop ? "35%" : mobilePanel === "code" ? "100%" : "0%"}
          maxSize={isDesktop ? "70%" : mobilePanel === "code" ? "100%" : "0%"}
          className={cn(
            "flex h-full min-h-0 flex-col",
            !isDesktop && mobilePanel !== "code" && "hidden",
          )}
          inert={!isDesktop && mobilePanel !== "code"}
          aria-label="Effect source"
        >
          <div className="flex min-h-11 shrink-0 flex-wrap items-center gap-1 border-b bg-muted/10 px-2 py-1">
            {isScript ? (
              <Select
                value={scriptLanguage}
                onValueChange={(value) =>
                  handleScriptLanguageChange(value as "js" | "ts")
                }
              >
                <SelectTrigger
                  aria-label="Script language"
                  className="h-8 w-36 text-xs"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="js">JavaScript</SelectItem>
                  <SelectItem value="ts">TypeScript</SelectItem>
                </SelectContent>
              </Select>
            ) : (
              <>
                <TabButton
                  active={activeTab === "wgsl"}
                  onClick={() => {
                    setSelectedTab("wgsl");
                    setReferenceContext(null);
                  }}
                  problems={
                    wgslDiagnostics.filter((d) => d.severity === "error").length
                  }
                >
                  WGSL
                </TabButton>
                <TabButton
                  active={activeTab === "glsl"}
                  onClick={() => {
                    setSelectedTab("glsl");
                    setReferenceContext(null);
                  }}
                  problems={
                    glslDiagnostics.filter((d) => d.severity === "error").length
                  }
                >
                  GLSL{" "}
                  <span className="text-muted-foreground ml-1 font-normal">
                    optional
                  </span>
                </TabButton>
              </>
            )}
            <div className="flex-1" />
            <Button
              size="sm"
              variant="ghost"
              className="hidden h-7 text-xs lg:inline-flex"
              onClick={() => setShowTemplates(true)}
            >
              <Sparkles className="size-3.5" />
              Starters
            </Button>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  size="sm"
                  variant="ghost"
                  className="hidden h-7 text-xs lg:inline-flex"
                >
                  <PanelsTopLeft className="size-3.5" />
                  Layout
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuLabel>Workspace</DropdownMenuLabel>
                {(["Balanced", "Code focus", "Preview focus"] as const).map(
                  (preset) => (
                    <DropdownMenuItem
                      key={preset}
                      onSelect={() => applyPreset(preset)}
                    >
                      {preset}
                    </DropdownMenuItem>
                  ),
                )}
                <DropdownMenuSeparator />
                <DropdownMenuItem onSelect={resetLayout}>
                  <RotateCcw className="size-3.5" />
                  Reset layout
                </DropdownMenuItem>
                <p className="max-w-52 px-2 py-1.5 text-[11px] text-muted-foreground">
                  Panel sizes are remembered on this device.
                </p>
              </DropdownMenuContent>
            </DropdownMenu>
            {sourceIssue ? (
              <span className="text-destructive text-xs">{sourceIssue}</span>
            ) : null}
            <Button
              type="button"
              variant={showReference ? "secondary" : "ghost"}
              size="sm"
              onClick={() => setShowReference((value) => !value)}
              aria-pressed={showReference}
            >
              <BookOpen className="mr-1 h-4 w-4" />
              Reference
            </Button>
          </div>

          <ResizablePanelGroup
            orientation="vertical"
            id="source-diagnostics"
            groupRef={diagnosticsRef}
            onLayoutChanged={isDesktop ? remember("diagnostics") : undefined}
            className="flex-1"
          >
            <ResizablePanel
              id="editor"
              minSize="35%"
              defaultSize={`${initialLayout.diagnostics.editor}%`}
            >
              <ResizablePanelGroup
                orientation={isReferenceBeside ? "horizontal" : "vertical"}
                id="source-reference"
                groupRef={referenceRef}
                onLayoutChanged={isDesktop ? remember("reference") : undefined}
              >
                <ResizablePanel
                  id="code"
                  minSize="40%"
                  defaultSize={`${initialLayout.reference.code}%`}
                  className="relative h-full"
                >
                  {isScript ? (
                    <CodeEditor
                      onContextChange={handleContextChange}
                      ref={jsEditorRef}
                      key={scriptLanguage}
                      language={scriptLanguage}
                      params={draft.params}
                      value={
                        scriptLanguage === "ts"
                          ? draft.typescript
                          : draft.script
                      }
                      onChange={(value) =>
                        patch(
                          scriptLanguage === "ts"
                            ? { typescript: value }
                            : { script: value },
                        )
                      }
                      diagnostics={jsDiagnostics}
                      className="h-full"
                    />
                  ) : (
                    <>
                      <CodeEditor
                        onContextChange={handleContextChange}
                        ref={wgslEditorRef}
                        language="wgsl"
                        params={draft.params}
                        value={draft.wgsl}
                        onChange={(value) => patch({ wgsl: value })}
                        diagnostics={wgslDiagnostics}
                        className={cn(
                          "h-full",
                          activeTab !== "wgsl" && "hidden",
                        )}
                      />
                      <CodeEditor
                        onContextChange={handleContextChange}
                        ref={glslEditorRef}
                        language="glsl"
                        params={draft.params}
                        value={draft.glsl}
                        onChange={(value) => patch({ glsl: value })}
                        diagnostics={glslDiagnostics}
                        className={cn(
                          "h-full",
                          activeTab !== "glsl" && "hidden",
                        )}
                      />
                    </>
                  )}
                </ResizablePanel>
                {showReference ? (
                  <>
                    <ResizableHandle
                      withHandle
                      aria-label="Resize code and reference"
                    />
                    <ResizablePanel
                      id="reference"
                      minSize="25%"
                      maxSize="60%"
                      defaultSize={`${initialLayout.reference.reference}%`}
                      className="h-full overflow-y-auto p-3"
                      aria-label="Effect API reference"
                    >
                      <ContractReference
                        context={referenceContext}
                        onInsert={(source) =>
                          editorRefFor(
                            isScript ? scriptLanguage : activeTab,
                          ).current?.insertText(source)
                        }
                        language={isScript ? scriptLanguage : activeTab}
                        params={draft.params}
                      />
                    </ResizablePanel>
                  </>
                ) : null}
              </ResizablePanelGroup>
            </ResizablePanel>
            {diagnosticsOpen ? (
              <>
                <ResizableHandle
                  withHandle
                  aria-label="Resize code and diagnostics"
                />
                <ResizablePanel
                  id="diagnostics"
                  defaultSize={`${initialLayout.diagnostics.diagnostics}%`}
                  minSize="15%"
                  maxSize="65%"
                  aria-label="Diagnostics"
                >
                  <DiagnosticsPanel
                    status={
                      typeScriptDiagnostics.length
                        ? { kind: "script-error" }
                        : compileStatus
                    }
                    diagnostics={allDiagnostics}
                    onSelect={revealDiagnostic}
                  />
                </ResizablePanel>
              </>
            ) : null}
          </ResizablePanelGroup>

          <div className="flex shrink-0 justify-end border-t px-3 pb-[max(0.5rem,env(safe-area-inset-bottom))]">
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                setShowDiagnostics(!diagnosticsOpen);
                setDismissedDiagnostics(diagnosticsOpen ? diagnosticKey : null);
              }}
              aria-expanded={diagnosticsOpen}
            >
              {allDiagnostics.length
                ? `${allDiagnostics.length} diagnostics`
                : "No problems"}{" "}
              · {diagnosticsOpen ? "Collapse" : "Expand"}
            </Button>
          </div>
        </ResizablePanel>

        {isDesktop ? (
          <ResizableHandle withHandle aria-label="Resize code and preview" />
        ) : null}

        {/* Inspector column */}
        <ResizablePanel
          id="preview"
          defaultSize={`${initialLayout.workbench.preview}%`}
          minSize={
            isDesktop ? "30%" : mobilePanel === "preview" ? "100%" : "0%"
          }
          maxSize={
            isDesktop ? "65%" : mobilePanel === "preview" ? "100%" : "0%"
          }
          className={cn(
            "h-full",
            !isDesktop && mobilePanel !== "preview" && "hidden",
          )}
          inert={!isDesktop && mobilePanel !== "preview"}
          aria-label="Effect preview and controls"
        >
          <ResizablePanelGroup
            orientation="vertical"
            id="preview-inspector"
            groupRef={inspectorRef}
            onLayoutChanged={isDesktop ? remember("inspector") : undefined}
            disabled={!isDesktop}
            className={!isDesktop ? "mobile-inspector" : undefined}
          >
            <ResizablePanel
              id="stage"
              defaultSize={`${initialLayout.inspector.stage}%`}
              minSize="30%"
              className="flex h-full flex-col overflow-y-auto p-3"
            >
              <PreviewStage
                fill={isDesktop}
                initialSession={view?.preview}
                onSessionChange={rememberPreview}
                status={
                  <div className="space-y-1">
                  <p className="text-xs">Editing {activeTab.toUpperCase()} · Preview {backend ?? "starting"}</p>
                  {!isScript && <p className="text-xs" role="status">{(["webgl", "webgpu"] as const).map(renderer => {
                    const check = checks[renderer];
                    const state = unavailable[renderer] ? "unavailable" : !check ? "not checked" : check.sourceKey !== sourceKeyOf(definition) ? "stale" : check.result.status === "ok" ? "passed" : check.result.status === "error" ? "failed" : "fallback";
                    return `${renderer === "webgl" ? "WebGL" : "WebGPU"}: ${state}`;
                  }).join(" · ")}</p>}
                  <PreviewStatus
                    status={compileStatus}
                    failed={compileFailed}
                    backend={backend}
                    script={isScript}
                    onDiagnostics={() => {
                      setShowDiagnostics(true);
                      if (!isDesktop) setMobilePanel("code");
                    }}
                  />
                  </div>
                }
                captureRef={captureRef}
                definition={debouncedDefinition}
                params={coercedPreviewValues}
                onCompiled={handleCompiled}
                onScript={handleScript}
                onBackend={value => { setBackend(value); const requested = previewSession.current?.preference ?? "webgl"; setUnavailable(current => ({ ...current, [requested]: requested !== value, [value]: false })); }}
                onUnavailable={() => { const failed = previewSession.current?.preference ?? "webgl"; setUnavailable(current => ({ ...current, [failed]: true })); }}
                className="aspect-square w-full overflow-hidden rounded-md border"
              />
            </ResizablePanel>
            {isDesktop ? <ResizableHandle
              withHandle
              aria-label="Resize preview and controls"
            /> : null}
            <ResizablePanel
              id="inspector"
              defaultSize={`${initialLayout.inspector.inspector}%`}
              minSize="25%"
              className="h-full overflow-y-auto overscroll-contain scroll-pt-14 pb-16"
              aria-label="Effect controls and details"
            >
              <div
                className="sticky top-0 z-10 flex flex-wrap items-center gap-1 border-b bg-background/95 p-2 backdrop-blur-sm"
                aria-label="Inspector mode"
              >
                {[
                  {
                    id: "controls",
                    label: "Controls",
                    icon: SlidersHorizontal,
                  },
                  { id: "player", label: "Player controls", icon: Eye },
                  { id: "details", label: "Details" },
                ].map((tab) => (
                  <Button
                    key={tab.id}
                    size="sm"
                    variant={inspectorTab === tab.id ? "secondary" : "ghost"}
                    aria-pressed={inspectorTab === tab.id}
                    className="h-8 gap-1.5 px-2 text-xs"
                    onClick={() => setInspectorTab(tab.id)}
                  >
                    {tab.icon && <tab.icon className="size-3.5" />}
                    {tab.label}
                  </Button>
                ))}
              </div>
              {inspectorTab === "player" && (
                <div className="space-y-4 p-4">
                  <div>
                    <p className="workshop-eyebrow">In the scene</p>
                    <h3 className="mt-1 break-words text-lg font-medium [overflow-wrap:anywhere]">
                      {draft.name || "Untitled effect"}
                    </h3>
                    <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                      Your authored controls, as they appear in the scene
                      inspector. Try the saved defaults before sharing.
                    </p>
                  </div>
                  <div className="rounded-xl border bg-card/30 p-4">
                    <EffectParamFields
                      params={draft.params}
                      values={coercedPreviewValues}
                      onChange={setPreviewValues}
                    />
                  </div>

                  <p className="text-[11px] text-muted-foreground">
                    Preview values only. This does not change defaults or scene
                    permissions.
                  </p>
                </div>
              )}
              <div
                className={cn(
                  "space-y-3 border-b p-3",
                  inspectorTab !== "details" && "hidden",
                )}
              >
                <h3 className="text-muted-foreground text-xs font-medium uppercase tracking-wide">
                  Details
                </h3>
                <div className="space-y-1">
                  <Label
                    htmlFor="effect-description"
                    className={cn(
                      "text-xs",
                      descriptionIssue && "text-destructive",
                    )}
                  >
                    Description
                  </Label>
                  <textarea
                    id="effect-description"
                    value={draft.description}
                    onChange={(event) =>
                      patch({ description: event.target.value })
                    }
                    maxLength={EFFECT_LIMITS.maxDescriptionLength}
                    rows={3}
                    placeholder="What does this effect do, and which params matter?"
                    className="border-input bg-transparent placeholder:text-muted-foreground focus-visible:ring-ring w-full resize-y rounded-md border px-3 py-2 text-xs shadow-xs outline-none focus-visible:ring-1"
                  />
                  {descriptionIssue ? (
                    <p className="text-destructive text-[11px]">
                      {descriptionIssue}
                    </p>
                  ) : null}
                </div>
                <div className="space-y-1">
                  <Label htmlFor="effect-category" className="text-xs">
                    Category
                  </Label>
                  <Select
                    value={draft.category ?? "Other"}
                    onValueChange={(value) =>
                      patch({
                        category: value as EffectDefinition["category"],
                      })
                    }
                  >
                    <SelectTrigger
                      id="effect-category"
                      size="sm"
                      className="w-full text-xs"
                    >
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {EFFECT_CATEGORIES.map((category) => (
                        <SelectItem
                          key={category}
                          value={category}
                          className="text-xs"
                        >
                          {category}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-1">
                  <Label className="text-xs">Kind</Label>
                  <Select
                    disabled={target.kind === "existing" && target.isOwner}
                    value={draft.kind}
                    onValueChange={(value) =>
                      handleKindChange(value as EffectKind)
                    }
                  >
                    <SelectTrigger className="h-8 text-xs">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="shader" className="text-xs">
                        Shader: paints colour and animation on the map
                      </SelectItem>
                      <SelectItem value="script" className="text-xs">
                        Script: computes lit geometry from lights and mirrors
                      </SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-1">
                    <Label className="text-xs">Darkness coverage</Label>
                    <Select
                      value={draft.coverage.kind}
                      onValueChange={(value) =>
                        patch({
                          coverage: { kind: value as EffectCoverage["kind"] },
                        })
                      }
                    >
                      <SelectTrigger className="h-8 text-xs">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="circle" className="text-xs">
                          {isScript ? "Returned geometry plus radius circle" : "Circle (cuts darkness)"}
                        </SelectItem>
                        <SelectItem value="none" className="text-xs">
                          {isScript ? "Returned geometry only" : "None (paint only)"}
                        </SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="space-y-1">
                    <Label className="text-xs">Blend</Label>
                    <Select
                      value={draft.blend}
                      onValueChange={(value) =>
                        patch({ blend: value as EffectBlend })
                      }
                    >
                      <SelectTrigger className="h-8 text-xs">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="normal" className="text-xs">
                          Normal
                        </SelectItem>
                        <SelectItem value="add" className="text-xs">
                          Additive
                        </SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                </div>
              </div>

              <div
                className={cn("p-3", inspectorTab !== "controls" && "hidden")}
              >
                <ParamsEditor
                  values={coercedPreviewValues}
                  onValuesChange={setPreviewValues}
                  params={draft.params}
                  onChange={setParams}
                  issues={issues}
                  kind={draft.kind}
                />
              </div>
            </ResizablePanel>
          </ResizablePanelGroup>
        </ResizablePanel>
      </ResizablePanelGroup>
    </div>
  );
}

function TabButton({
  active,
  problems,
  onClick,
  children,
}: {
  active: boolean;
  problems: number;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      role="tab"
      aria-selected={active}
      className={cn(
        "inline-flex h-8 items-center rounded-md px-3 text-xs font-medium transition-colors",
        active
          ? "bg-secondary text-foreground"
          : "text-muted-foreground hover:text-foreground",
      )}
    >
      {children}
      {problems > 0 ? (
        <span className="bg-destructive text-destructive-foreground ml-2 inline-flex h-4 min-w-4 items-center justify-center rounded-full px-1 text-[10px]">
          {problems}
        </span>
      ) : null}
    </button>
  );
}
