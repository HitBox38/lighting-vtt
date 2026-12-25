import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { EFFECT_STARTERS } from "../shared/effectStarters";
import { assembleGlslFragment, assembleWgsl, usesTime } from "../shared/effectShaderContract";

test("only a visible effect that moves keeps asking for frames, and a changed one is drawn once", () => {
  // Isolate the minimal page and its globals from other suites.
  const result = spawnSync(process.execPath, ["--tsconfig-override", "tsconfig.app.json", resolve(import.meta.dir, "fixtures/effectFrames.ts")], { encoding: "utf8" });
  expect(result.status, result.stderr).toBe(0);
  expect(result.stdout).toContain("effect frames verified");
}, 30_000);

test("a shader counts as timeless only when it cannot read the time", () => {
  const moving = [
    "vec4 effectMain(EffectInput fx) { return vec4(sin(fx.time)); }",
    "vec4 effectMain(EffectInput fx) { return vec4(sin(uTime)); }",
    "#define T fx.time\nvec4 effectMain(EffectInput fx) { return vec4(T); }",
    "float wave(EffectInput i) { return i . time; }\nvec4 effectMain(EffectInput fx) { return vec4(wave(fx)); }",
    "vec4 effectMain(EffectInput fx) { return vec4(fx.ti\\\nme); }",
    "// still\rvec4 effectMain(EffectInput fx) { return vec4(fx.time); }",
    "fn effectMain(fx: EffectInput) -> vec4<f32> { return vec4<f32>(effectUniforms.uTime); }",
    "fn effectMain(fx: EffectInput) -> vec4<f32> { let u = &effectUniforms; return vec4<f32>((*u).uTime); }",
  ];
  for (const source of moving) expect(usesTime(source), source).toBe(true);
  for (const starter of EFFECT_STARTERS) {
    for (const source of [starter.wgsl, starter.glsl]) if (source?.includes("effectMain")) expect(usesTime(source), starter.name).toBe(true);
  }

  const still = "vec4 effectMain(EffectInput fx) { return sampleMap(fx.uv) * effectParam(0) * fx.dist * fx.radius; }";
  expect(usesTime(still)).toBe(false);
  // The code around the author's always names the time, so only the author's own source may be checked.
  expect(usesTime(assembleGlslFragment(still).source)).toBe(true);
  expect(usesTime(assembleWgsl(still).source)).toBe(true);
});
