import { mock } from "bun:test";
import assert from "node:assert/strict";
import { getFunctionName, type FunctionReference } from "convex/server";
import type { ReactNode } from "react";
import type { SceneDraft } from "../../src/pages/LandingPage/sceneDraft/draft";
import { createTestContainer, reactProps, type FakeNode } from "./reactDom";

const scenario = process.argv[2];
const container = createTestContainer("/");
const reload = scenario.startsWith("reload");
const quotaLimited = scenario === "reload and reselect" || scenario === "modal sign-in without image storage";
let signedIn = !scenario.startsWith("modal");
let redirect = "";
let stored: string | null = null;
const uploaded: File[] = [];
const writes: string[] = [];
const resumed: Array<SceneDraft | undefined> = [];
const file = new File(["map bytes"], "Crypt.webp", { type: "image/webp" });
const draft: SceneDraft = {
  file,
  lights: [{ id: "torch", type: "radial", color: "#ffffff", radius: 85, x: 20, y: 30, intensity: 1, hidden: false, locked: false }],
};

Object.assign(globalThis, {
  sessionStorage: {
    getItem: () => stored,
    setItem: (_key: string, value: string) => {
      if (quotaLimited && JSON.parse(value).image) throw new Error("Storage full");
      stored = value;
    },
    removeItem: () => { stored = null; },
  },
  FileReader: class {
    result = "";
    onload = () => {};
    async readAsDataURL(source: File) {
      this.result = "data:image/webp;base64," + Buffer.from(await source.arrayBuffer()).toString("base64");
      this.onload();
    }
  },
});

mock.module("@clerk/react", () => ({
  useAuth: () => ({ isLoaded: true, isSignedIn: signedIn, userId: signedIn ? "dm" : null }),
  useClerk: () => ({ openSignUp: (options: { forceRedirectUrl: string }) => { redirect = options.forceRedirectUrl; } }),
}));
mock.module("@posthog/react", () => ({ usePostHog: () => ({ capture() {} }) }));
mock.module("../../src/lib/hooks/useAnalyticsView", () => ({ useAnalyticsView() {} }));
mock.module("../../src/lib/analytics", () => ({ ANALYTICS_EVENTS: {}, setSceneEntrySource() {}, errorCategory: () => "test" }));
mock.module("../../src/utils/uploadthing", () => ({
  useMapUpload: () => ({
    async startUpload(file: File) {
      uploaded.push(file);
      return [{ key: "map", ufsUrl: "https://test.invalid/map.webp" }];
    },
    readyThumbnail: async () => "https://test.invalid/thumbnail.webp",
    discardThumbnail: () => assert.fail("A saved scene keeps its thumbnail"),
  }),
  useDeleteUploadedFile: () => async () => assert.fail("A saved map must survive a failed lighting update"),
}));
mock.module("convex/react", () => ({
  useConvexAuth: () => ({ isAuthenticated: signedIn, isLoading: false }),
  useMutation: (mutation: FunctionReference<"mutation">) => async (args: { id: string; lights: unknown; thumbnailUrl?: string }) => {
    const name = getFunctionName(mutation);
    writes.push(name);
    if (name === "scenes:create") {
      assert.equal(args.thumbnailUrl, "https://test.invalid/thumbnail.webp");
      return "created";
    }
    assert.equal(args.id, "created");
    assert.deepEqual(args.lights, draft.lights);
    if (scenario === "double submit and lighting retry" && writes.length === 2) throw new Error("Retry lighting");
  },
}));
// Render the actual form and its handlers inline, without Radix's focus trap or portal.
const inline = ({ children }: { children: ReactNode }) => children;
mock.module("../../src/components/ui/dialog", () => ({
  Dialog: inline, DialogContent: inline, DialogHeader: inline, DialogTitle: inline,
  DialogDescription: inline, DialogFooter: inline,
}));

const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { createMemoryRouter, RouterProvider } = await import("react-router-dom");
const { SaveScene } = await import("../../src/pages/LandingPage/sceneDraft/SaveScene");
const { stageDraft, restoreDraft } = await import("../../src/pages/LandingPage/sceneDraft/draft");

const router = createMemoryRouter([{
  path: "*",
  element: <SaveScene draft={reload ? null : draft} onResume={scene => resumed.push(scene)} />,
}], { initialEntries: [reload ? "/#continue-scene" : "/"] });
const path = () => {
  const { pathname, search, hash } = router.state.location;
  return pathname + search + hash;
};

function find(name: string, matches: (node: FakeNode) => boolean = () => true) {
  const node = [...container.all()].find(n => n.nodeName === name && matches(n));
  assert.ok(node, `Missing ${name} in ${container.textContent}`);
  return node;
}
const click = (label: string) => act(async () => {
  const button = find("BUTTON", node => node.textContent.trim() === label);
  await reactProps<{ onClick(): void | Promise<void> }>(button).onClick();
});
const submit = () => reactProps<{ onSubmit(event: { preventDefault(): void }): Promise<void> }>(find("FORM")).onSubmit;
const event = { preventDefault() {} };
const root = createRoot(container as unknown as Element);
if (reload) await stageDraft(draft);
await act(async () => {
  root.render(<RouterProvider router={router} />);
});
if (!reload) await click("Continue with this map");
if (!signedIn) {
  assert.equal(redirect, "/#continue-scene");
  assert.equal(!!restoreDraft()?.file, !quotaLimited);
  signedIn = true;
  await act(async () => { await router.navigate(redirect); });
}
// Wait for the same lazy module that SaveScene requested, including on a cold start.
await act(async () => { await import("../../src/pages/LandingPage/sceneDraft/SaveDialog"); });
assert.match(container.textContent, /Keep this encounter/);
assert.equal(uploaded.length, 0, "opening a dialog must not upload a map");

if (scenario === "double submit and lighting retry") {
  const send = submit();
  await act(async () => { await Promise.all([send(event), send(event)]); });
  assert.deepEqual(uploaded, [file]);
  assert.deepEqual(writes, ["scenes:create", "scenes:update"]);
  assert.match(container.textContent, /Retry lighting/);
  await act(async () => { await submit()(event); });
  assert.deepEqual(writes, ["scenes:create", "scenes:update", "scenes:update"]);
  assert.equal(uploaded.length, 1);
  assert.equal(path(), "/scene?id=created");
} else if (scenario === "reload and reselect") {
  const select = (picked?: File) => act(async () => {
    const picker = find("INPUT", node => reactProps<{ type?: string }>(node).type === "file");
    reactProps<{ onChange(event: { target: { files: File[] } }): void }>(picker).onChange({ target: { files: picked ? [picked] : [] } });
  });
  await select(new File([file], "Wrong.webp", { type: file.type }));
  assert.match(container.textContent, /Choose the original map/);
  await submit()(event);
  assert.equal(uploaded.length, 0);
  await select(file);
  await select();
  assert.doesNotMatch(container.textContent, /Choose the original map/);
  await act(async () => { await submit()(event); });
  assert.equal(uploaded[0], file);
  assert.equal(path(), "/scene?id=created");
} else {
  assert.doesNotMatch(container.textContent, /Choose the same image/);
  await click("Cancel");
  assert.equal(path(), "/#try-map");
  assert.equal(stored, null);
  assert.equal(uploaded.length, 0);
  if (reload) {
    assert.deepEqual(resumed[0]?.lights, draft.lights);
    assert.equal(await resumed[0]?.file.text(), await file.text());
  } else {
    assert.deepEqual(resumed, [undefined], "a live map must not be replaced on cancel");
  }
}
await act(async () => { root.unmount(); });
console.log(scenario + " verified");
