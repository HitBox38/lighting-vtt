import { dirname, join } from "node:path";

/** Source folder of an installed Convex component, wherever node_modules is: a nested worktree uses its parent's. */
export function componentRoot(name: string) {
  return join(dirname(Bun.resolveSync(`@convex-dev/${name}/package.json`, import.meta.dir)), "src/component");
}
