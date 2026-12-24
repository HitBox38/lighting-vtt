import { mock } from "bun:test";
import assert from "node:assert/strict";
import type { ReactNode } from "react";

// Separate process: the real page runs in React against a minimal document and a controllable catalog query.
class FakeNode {
  nodeType = 1;
  namespaceURI = "http://www.w3.org/1999/xhtml";
  style = { setProperty() {} };
  childNodes: FakeNode[] = [];
  parentNode: FakeNode | null = null;
  attributes: Record<string, string> = {};
  data = "";
  constructor(public nodeName: string, public ownerDocument: unknown) {}
  get tagName() { return this.nodeName; }
  get firstChild() { return this.childNodes[0] ?? null; }
  get textContent(): string { return this.nodeType === 3 ? this.data : this.childNodes.map((child) => child.textContent).join(""); }
  set textContent(text: string) {
    this.childNodes = [];
    if (text) this.appendChild(createText(text));
  }
  get nodeValue() { return this.data; }
  set nodeValue(text: string) { this.data = text; }
  setAttribute(name: string, value: unknown) { this.attributes[name] = String(value); }
  removeAttribute(name: string) { delete this.attributes[name]; }
  addEventListener() {}
  removeEventListener() {}
  appendChild(child: FakeNode) { return this.insertBefore(child, null); }
  insertBefore(child: FakeNode, before: FakeNode | null) {
    child.parentNode?.removeChild(child);
    this.childNodes.splice(before ? this.childNodes.indexOf(before) : this.childNodes.length, 0, child);
    child.parentNode = this;
    return child;
  }
  removeChild(child: FakeNode) {
    this.childNodes.splice(this.childNodes.indexOf(child), 1);
    child.parentNode = null;
    return child;
  }
  *all(): Generator<FakeNode> {
    yield this;
    for (const child of this.childNodes) yield* child.all();
  }
}
const document: Record<string, unknown> = {
  nodeType: 9, activeElement: null, addEventListener() {}, removeEventListener() {},
  createElement: (name: string) => new FakeNode(name.toUpperCase(), document),
  createElementNS: (_namespace: string, name: string) => new FakeNode(name, document),
  createTextNode: (text: string) => createText(text),
};
function createText(text: string) {
  const node = new FakeNode("#text", document);
  node.nodeType = 3;
  node.data = text;
  return node;
}
Object.assign(globalThis, {
  document, IS_REACT_ACT_ENVIRONMENT: true,
  window: Object.assign(globalThis, { document, HTMLIFrameElement: class {}, location: new URL("https://test.invalid/effects") }),
});

type Outcome = "loading" | "error" | number;
/** What the catalog query does for each set of filters. */
let outcome: (args: { search: string; mine: boolean }) => Outcome = () => "loading";
let cardMounts = 0;
let refresh = () => {};
const { createElement, useEffect, useReducer, act } = await import("react");
const nothing = () => null;
const children = ({ children }: { children?: ReactNode }) => children;
mock.module("convex/react", () => ({
  useConvexAuth: () => ({ isAuthenticated: true }),
  useQuery: (_name: unknown, args: unknown) => (args === "skip" ? undefined : true),
  usePaginatedQuery: (_name: unknown, args: { search: string; mine: boolean }) => {
    const [, update] = useReducer((n: number) => n + 1, 0);
    useEffect(() => { refresh = update; }, []);
    const now = outcome(args);
    if (now === "error") throw new Error("Server Error");
    return now === "loading"
      ? { status: "LoadingFirstPage", results: [] }
      : { status: "Exhausted", results: Array.from({ length: now }, (_, i) => ({ _id: `e${i}`, name: `Effect ${i}` })) };
  },
}));
mock.module("@clerk/react", () => ({ useUser: () => ({ user: { id: "me" } }), UserButton: nothing, Show: nothing, SignInButton: nothing }));
mock.module("../../src/lib/hooks/useAnalyticsView", () => ({ useAnalyticsView() {} }));
mock.module("../../src/lib/analytics", () => ({ ANALYTICS_EVENTS: {}, capture() {} }));
mock.module("../../src/components/ui/select", () => ({ Select: children, SelectContent: children, SelectItem: children, SelectTrigger: children, SelectValue: nothing }));
mock.module("../../src/components/organisms/AppSettingsDialog", () => ({ AppSettingsDialog: nothing }));
mock.module("../../src/components/organisms/EffectPreview/EffectPreview", () => ({ EffectPreview: nothing }));
mock.module("../../src/components/molecules/EffectGlyph/EffectGlyph", () => ({ EffectGlyph: nothing }));
mock.module("../../src/components/molecules/PlaceEffectButton/PlaceEffectButton", () => ({ PlaceEffectButton: nothing }));
mock.module("../../src/pages/EffectLibraryPage/components/EffectDetail", () => ({ EffectDetail: nothing }));
mock.module("../../src/pages/EffectLibraryPage/components/ModerationQueue", () => ({ ModerationQueue: nothing }));
mock.module("../../src/pages/EffectLibraryPage/components/EffectCard", () => ({
  EffectCard: ({ effect }: { effect: { name: string } }) => {
    useEffect(() => { cardMounts++; }, []);
    return effect.name;
  },
}));

const { createRoot } = await import("react-dom/client");
const { MemoryRouter, useNavigate } = await import("react-router-dom");
const { EffectLibraryPage } = await import("../../src/pages/EffectLibraryPage/EffectLibraryPage");
const { BASICS } = await import("../../src/lib/effects/catalog");
const shown = (community: number) => `${community + BASICS.length} effects shown`;

let navigate: ReturnType<typeof useNavigate>;
function Navigator() {
  const go = useNavigate();
  useEffect(() => { navigate = go; });
  return null;
}
const container = new FakeNode("DIV", document);
const find = (matches: (node: FakeNode) => boolean) => [...container.all()].find(matches);
const count = () => find((node) => node.attributes.id === "effect-result-count")!.childNodes[0].textContent;
const liveRegion = () => find((node) => node.attributes["aria-live"] === "polite")!;
const alert = () => find((node) => node.attributes.role === "alert");
/** Every text the live region held during a step, so a passing wrong announcement is caught too. */
const announced: string[] = [];
const originalSet = Object.getOwnPropertyDescriptor(FakeNode.prototype, "textContent")!.set!;
Object.defineProperty(FakeNode.prototype, "textContent", {
  ...Object.getOwnPropertyDescriptor(FakeNode.prototype, "textContent"),
  set(this: FakeNode, text: string) {
    originalSet.call(this, text);
    if (this.attributes["aria-live"] === "polite") announced.push(text);
  },
});
async function step(action: () => void) {
  announced.length = 0;
  await act(async () => { action(); });
}
const go = (search: string) => step(() => { void navigate(`/effects${search}`); });
const settleTo = (next: typeof outcome) => step(() => { outcome = next; refresh(); });
const retry = () => {
  const button = [...alert()!.all()].find((node) => node.nodeName === "BUTTON")!;
  const props = Object.entries(button).find(([key]) => key.startsWith("__reactProps$"))![1] as { onClick: () => void };
  return step(() => props.onClick());
};
async function open(first: typeof outcome, search = "") {
  outcome = first;
  const root = createRoot(container as unknown as Element, { onCaughtError() {} });
  await step(() => root.render(createElement(MemoryRouter, { initialEntries: [`/effects${search}`] }, createElement(Navigator), createElement(EffectLibraryPage))));
}

const scenario = process.argv[2];
if (scenario === "first-failure") {
  await open(() => "error");
  assert.ok(alert());
  assert.ok(liveRegion().textContent.startsWith(`${shown(0)}.`), "a failed first load is not announced as loading");
  await go("?tab=mine");
  assert.equal(count(), "Effects unavailable", "a failure is not shown as an empty list");
  assert.match(liveRegion().textContent, /^Effects unavailable\./);
  outcome = () => "loading";
  await retry();
  assert.equal(alert(), undefined);
  assert.equal(liveRegion().textContent, "Loading effects.");
  await settleTo(() => "error");
  assert.match(liveRegion().textContent, /^Effects unavailable\./, "a failed retry is reported again");
  outcome = () => 2;
  await retry();
  assert.equal(count(), "2 effects shown");
  assert.match(liveRegion().textContent, /^2 effects shown\./);
}

if (scenario === "later-failure") {
  await open(() => 3, "?tab=mine");
  assert.equal(count(), "3 effects shown");
  await settleTo(() => "error");
  assert.ok(alert());
  assert.equal(count(), "Effects unavailable");
  assert.ok(announced.length > 0 && announced.every((text) => text.startsWith("Effects unavailable.")), announced.join(" | "));
}

if (scenario === "tabs") {
  await open(() => 3);
  assert.equal(count(), shown(3));
  await go("?tab=reports");
  assert.equal(liveRegion().textContent, "Moderation reports selected.");
  outcome = () => "loading";
  await go("");
  assert.deepEqual(announced, ["Loading effects."], "coming back does not announce an old or empty count");
  await settleTo(() => 4);
  assert.equal(count(), shown(4));
}

if (scenario === "filters") {
  await open(({ search }) => (search === "slow" ? "loading" : search === "bad" ? "error" : 3));
  assert.equal(cardMounts, 3);
  await go("?q=e");
  assert.equal(cardMounts, 3, "typing in the search keeps the cards that are still shown");
  await go("?category=Magic&q=slow");
  assert.equal(count(), "0 effects shown", "the count does not include the previous filter's effects");
  assert.equal(liveRegion().textContent, "Loading effects.");
  await go("?category=Magic&q=bad");
  assert.ok(alert());
  await go("?category=Magic&q=bad&sort=name");
  assert.ok(alert(), "the same failed search stays failed");
  await go("?category=Atmosphere&q=bad");
  assert.ok(alert(), "new filters that also fail show the error again");
  assert.match(liveRegion().textContent, /^Effects unavailable\./);
  await go("?category=Magic&q=good");
  assert.equal(alert(), undefined, "new filters leave the error behind");
  assert.equal(count(), "3 effects shown");
}

console.log(`${scenario} verified`);
process.exit(0);
