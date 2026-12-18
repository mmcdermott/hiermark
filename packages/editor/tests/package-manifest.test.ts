import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

interface Manifest {
  dependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
  peerDependenciesMeta?: Record<string, { optional?: boolean }>;
}

const read = (path: string) => JSON.parse(readFileSync(path, "utf8")) as Manifest;
const own = read(join(__dirname, "..", "package.json"));
const require = createRequire(join(__dirname, "..", "package.json"));

/** The manifest of an installed dependency, found by walking up from its entry point. */
function manifestOf(name: string): Manifest {
  let dir = dirname(require.resolve(name));
  for (;;) {
    try {
      const m = JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as Manifest & {
        name?: string;
      };
      if (m.name === name) return m;
    } catch {
      // keep walking
    }
    const up = dirname(dir);
    if (up === dir) throw new Error(`manifest of ${name} not found`);
    dir = up;
  }
}

describe("package manifest (#141)", () => {
  it("declares every required peer of the collaboration extensions", () => {
    const declared = new Set([
      ...Object.keys(own.dependencies ?? {}),
      ...Object.keys(own.peerDependencies ?? {}),
    ]);
    const missing: string[] = [];
    for (const dep of [
      "@tiptap/extension-collaboration",
      "@tiptap/extension-collaboration-caret",
    ]) {
      expect(own.dependencies?.[dep]).toBeTruthy();
      const m = manifestOf(dep);
      for (const peer of Object.keys(m.peerDependencies ?? {})) {
        if (m.peerDependenciesMeta?.[peer]?.optional) continue;
        if (!declared.has(peer)) missing.push(`${dep} → ${peer}`);
      }
    }
    expect(missing).toEqual([]);
  });

  it("declares @tiptap/y-tiptap, which the collaboration extensions import", () => {
    expect(
      own.dependencies?.["@tiptap/y-tiptap"] ?? own.peerDependencies?.["@tiptap/y-tiptap"],
    ).toBeTruthy();
  });
});
