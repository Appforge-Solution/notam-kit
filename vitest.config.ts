import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    environment: "node",
    // test/redos.test.ts asserts timings and linear scaling; running files one at a
    // time keeps other workers from skewing those measurements.
    fileParallelism: false,
  },
});
