import { transformSync } from "@babel/core";
import reactCompiler from "babel-plugin-react-compiler";
import { expect, test } from "bun:test";
import { resolve } from "node:path";

// The compiler skips a component it cannot handle without failing the build, so
// an incompatible Babel version costs memoization and nothing else reports it.
const HOT_COMPONENTS = [
  "components/templates/GameCanvas/index.tsx",
  "components/organisms/EffectLayer/index.tsx",
  "components/organisms/LightingLayer/index.tsx",
  "components/organisms/MirrorLayer/index.tsx",
  "components/organisms/TokenLayer/index.tsx",
  "pages/EffectEditorPage/components/EffectEditor/index.tsx",
];

test.each(HOT_COMPONENTS)("React Compiler memoizes %s", async (file) => {
  const filename = resolve(import.meta.dir, "../src", file);
  const name = file.split("/").at(-2)!;
  const events: Array<{ kind: string; fnName?: string | null }> = [];
  transformSync(await Bun.file(filename).text(), {
    filename,
    babelrc: false,
    configFile: false,
    parserOpts: { plugins: ["typescript", "jsx"] },
    plugins: [[reactCompiler, { logger: { logEvent: (_file: string | null, event: (typeof events)[number]) => events.push(event) } }]],
  });
  expect(events.filter((event) => event.kind === "CompileSuccess").map((event) => event.fnName)).toContain(name);
});
