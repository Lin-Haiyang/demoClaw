import { resolve } from "node:path";
import { defineConfig } from "vite";

export default defineConfig({
  build: {
    outDir: resolve(__dirname, "dist/main"),
    emptyOutDir: true,
    lib: {
      entry: resolve(__dirname, "src/main/index.ts"),
      formats: ["cjs"],
      fileName: () => "index.js",
    },
    rollupOptions: {
      external: (id) =>
        id === "electron" || id.startsWith("node:") || id === "openclaw",
      output: {
        interop: "auto",
      },
    },
    target: "node22",
    sourcemap: true,
    minify: false,
  },
  resolve: {
    conditions: ["node"],
  },
});
