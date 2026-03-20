import { resolve } from "node:path";
import { defineConfig } from "vite";
import vitePluginSwcTransform from "vite-plugin-swc-transform";

export default defineConfig({
  root: resolve(__dirname, "src/renderer"),
  // 生产环境 loadFile(file://…/index.html) 必须用相对资源路径，否则 /assets/* 会指向磁盘根目录导致黑屏
  base: "./",
  build: {
    outDir: resolve(__dirname, "dist/renderer"),
    emptyOutDir: true,
    sourcemap: true,
  },
  plugins: [
    vitePluginSwcTransform({
      swcOptions: {
        jsc: {
          transform: {
            legacyDecorator: true,
            decoratorMetadata: false,
            useDefineForClassFields: false,
          },
          parser: {
            syntax: "typescript",
            decorators: true,
          },
        },
      },
    }),
  ],
});
