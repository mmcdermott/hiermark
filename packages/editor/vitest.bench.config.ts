import { defineConfig } from "vitest/config";

import base from "./vitest.config";

// `pnpm -F @hiermark/editor bench`: the per-keystroke benchmark, kept out of the test run.
export default defineConfig({
  ...base,
  test: { ...base.test, include: ["bench/**/*.bench.{ts,tsx}"] },
});
