// Build clean static public/ folder for Vercel (excludes Python bridge, secrets, and local caches)
import fs from "node:fs";
import path from "node:path";

const root = process.cwd();
const outDir = path.join(root, "public");

fs.rmSync(outDir, { recursive: true, force: true });
fs.mkdirSync(path.join(outDir, "assets"), { recursive: true });

const staticFiles = [
  "index.html",
  "styles.css",
  "app.js",
  "bridge.js",
  "tracker.js",
  "twin3d.js",
  "three.min.js",
];

for (const f of staticFiles) {
  const src = path.join(root, f);
  if (fs.existsSync(src)) fs.copyFileSync(src, path.join(outDir, f));
}

const assetFiles = [
  "cam-parcel.jpg",
  "logo.svg",
  "favicon.svg",
  "vec-parcel.svg",
  "vec-food.svg",
  "vec-security.svg",
  "vec-login-hero.svg",
];

for (const a of assetFiles) {
  const src = path.join(root, "assets", a);
  if (fs.existsSync(src)) fs.copyFileSync(src, path.join(outDir, "assets", a));
}

console.log(`Built public/ cleanly (${staticFiles.length} app files, ${assetFiles.length} assets).`);
