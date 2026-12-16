import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, "..");
const srcDir = path.join(projectRoot, "src");
const outDir = path.join(projectRoot, "dist-web");

const WEB_FILES = [
  "index.html",
  "styles.css",
  "core.js",
  "renderer.js",
  "icon.png",
  "icon.svg",
  "manifest.webmanifest",
];

const POINTS_WEB_FILES = ["index.html", "styles.css", "core.js", "renderer.js"];

await fs.rm(outDir, { recursive: true, force: true });
await fs.mkdir(outDir, { recursive: true });

for (const file of WEB_FILES) {
  await fs.copyFile(path.join(srcDir, file), path.join(outDir, file));
}

const pointsOutDir = path.join(outDir, "points");
await fs.mkdir(pointsOutDir, { recursive: true });
for (const file of POINTS_WEB_FILES) {
  await fs.copyFile(path.join(srcDir, "points", file), path.join(pointsOutDir, file));
}

await fs.writeFile(path.join(outDir, ".nojekyll"), "", "utf8");
console.log(
  `Built static web app to ${outDir} (${WEB_FILES.length} root + ${POINTS_WEB_FILES.length} points assets + .nojekyll)`,
);
