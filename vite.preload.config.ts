import { resolve } from "node:path";
import { defineConfig } from "vite";

export default defineConfig({
  build: {
    outDir: resolve(__dirname, "dist/preload"),
    emptyOutDir: true,
    lib: {
      entry: resolve(__dirname, "src/preload/index.ts"),
      formats: ["cjs"],
      fileName: () => "index.js",
    },
    rollupOptions: {
      external: ["electron"],
    },
    target: "node22",
    sourcemap: true,
    minify: false,
  },
});
