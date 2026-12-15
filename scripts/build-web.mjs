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

await fs.rm(outDir, { recursive: true, force: true });
await fs.mkdir(outDir, { recursive: true });

for (const file of WEB_FILES) {
  await fs.copyFile(path.join(srcDir, file), path.join(outDir, file));
}

await fs.writeFile(path.join(outDir, ".nojekyll"), "", "utf8");
console.log(`Built static web app to ${outDir} (${WEB_FILES.length} assets + .nojekyll)`);
