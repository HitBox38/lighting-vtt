// Minimal host for isolated React component tests. Install before importing react-dom/client.
export class FakeNode {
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
  remove() { this.parentNode?.removeChild(this); }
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

export function createTestContainer(path: string) {
  Object.assign(globalThis, {
    document, IS_REACT_ACT_ENVIRONMENT: true,
    window: Object.assign(globalThis, { document, HTMLIFrameElement: class {}, location: new URL(path, "https://test.invalid") }),
  });
  return new FakeNode("DIV", document);
}

export function reactProps<T>(node: FakeNode) {
  const props = Object.entries(node).find(([key]) => key.startsWith("__reactProps$"));
  if (!props) throw new Error(`Missing React props on ${node.nodeName}`);
  return props[1] as T;
}
