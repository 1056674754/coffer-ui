import { rm, mkdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import esbuild from "esbuild";

const root = path.dirname(fileURLToPath(import.meta.url));
process.chdir(root);
const dist = path.join(root, "dist");
await rm(dist, { recursive: true, force: true });
await mkdir(path.join(dist, "chunks"), { recursive: true });

const common = {
  bundle: true,
  minify: true,
  loader: { ".woff2": "dataurl", ".woff": "dataurl", ".ttf": "dataurl", ".png": "dataurl", ".svg": "dataurl" },
  logLevel: "info",
};

// 主岛 JS：按内容类型拆分 chunk；基础 island.css 仅含 tokens + create + island 壳样式。
await esbuild.build({
  ...common,
  entryPoints: ["src/main.tsx"],
  format: "esm",
  splitting: true,
  jsx: "automatic",
  loader: { ...common.loader, ".css": "css" },
  outdir: "dist",
  entryNames: "island",
  chunkNames: "chunks/[name]-[hash]",
});

// 大表格解析 Worker（普通脚本，放到 chunks 下由服务端内嵌；非 hash 文件走 no-cache）。
await esbuild.build({
  ...common,
  entryPoints: ["../../packages/sheet/src/xlsxParse.worker.ts"],
  format: "iife",
  outfile: "dist/chunks/xlsx-parse-worker.js",
});

// 独立样式包：运行时按内容类型懒加载，避免首屏加载 ~1.7MB 全量 CSS。
for (const [name, file] of [
  ["docs", "src/styles/docs.css"],
  ["katex", "src/styles/katex.css"],
  ["slides", "src/styles/slides.css"],
  ["sheet", "src/styles/sheet.css"],
  ["bitable", "src/styles/bitable.css"],
]) {
  await esbuild.build({
    ...common,
    entryPoints: [file],
    outfile: `dist/chunks/style-${name}.css`,
  });
}
console.log("island build complete");
