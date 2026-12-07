import { copyFile, mkdir, rm } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const packageRoot = resolve(projectRoot, "node_modules/drpy-webpack");
const outputRoot = resolve(projectRoot, "dist/drpy/assets");

const assets = [
  ["LICENSE", "LICENSE.drpy-webpack"],
  ["drpy2-fast/drpy2-fast.min.js", "drpy/drpy2-fast.min.js"],
  ["dist/drpy-core-fast.min.js", "dist/drpy-core-fast.min.js"],
  ["src/libs/cheerio.min.js", "lib/cheerio.min.js"]
];

// 构建时只带入运行 DRPY2 所需的固定文件，避免把上游仓库和开发依赖整体打进镜像。
await rm(outputRoot, { force: true, recursive: true });
for (const [source, target] of assets) {
  const targetPath = resolve(outputRoot, target);
  await mkdir(dirname(targetPath), { recursive: true });
  await copyFile(resolve(packageRoot, source), targetPath);
}
