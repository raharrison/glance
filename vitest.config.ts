// Frontend tests (npm test). They run in jsdom on the app's own Vite config, so the virtual icon
// manifest and asset imports resolve as in the app. tests/setup.ts stands in for the backend.
import { defineConfig, mergeConfig } from "vitest/config";
import viteConfig from "./vite.config.ts";

export default mergeConfig(viteConfig, defineConfig({
  test: {
    environment: "jsdom",
    include: ["tests/**/*.test.ts"],
    setupFiles: ["tests/setup.ts"],
    // every file gets fresh modules: app tests boot the whole frontend
    isolate: true,
    testTimeout: 10_000,
  },
}));
