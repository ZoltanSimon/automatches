// Cache-busting for static assets. Cloudflare tells browsers to keep CSS for
// hours, so a deploy that changes HTML and CSS together would otherwise pair
// new markup with old styles. assetUrl("/css/style.css") returns
// "/css/style.css?v=<hash of the file>", so the URL changes whenever the file
// does. The hash is recomputed only when the file's modification time changes.
import crypto from "crypto";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const repoRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), "../..");
const cache = new Map();

export function assetUrl(urlPath) {
  if (typeof urlPath !== "string" || !urlPath.startsWith("/")) return urlPath;
  const filePath = path.join(repoRoot, urlPath);
  try {
    const { mtimeMs } = fs.statSync(filePath);
    let entry = cache.get(filePath);
    if (!entry || entry.mtimeMs !== mtimeMs) {
      const hash = crypto.createHash("md5").update(fs.readFileSync(filePath)).digest("hex").slice(0, 10);
      entry = { mtimeMs, hash };
      cache.set(filePath, entry);
    }
    return `${urlPath}?v=${entry.hash}`;
  } catch {
    return urlPath;
  }
}

// Folders and single files of browser JavaScript (as served by backend/index.js).
const MODULE_DIRS = ["controllers", "components", "classes", "shared"];
const MODULE_FILES = ["common-functions.js", "common-styles.js", "instapics.js", "autotext.js", "backend/lib/match-xg.js"];
const IMPORT_MAP_TTL_MS = 5000;
let importMapCache = { builtAt: 0, json: "" };

function listJsFiles(dir) {
  const absolute = path.join(repoRoot, dir);
  if (!fs.existsSync(absolute)) return [];
  return fs.readdirSync(absolute, { withFileTypes: true }).flatMap((entry) => {
    const relative = `${dir}/${entry.name}`;
    if (entry.isDirectory()) return listJsFiles(relative);
    return entry.name.endsWith(".js") ? [relative] : [];
  });
}

// Import map that points every browser module at its versioned URL
// ("/components/table/data-table.js" → "...?v=<hash>"). Script tags only version
// the file they load; the map does the same for everything those files import,
// so a deploy never mixes freshly loaded and cached modules. Rebuilt at most
// every few seconds, so edits show up locally without a restart.
export function importMapJson() {
  const now = Date.now();
  if (now - importMapCache.builtAt < IMPORT_MAP_TTL_MS) return importMapCache.json;
  const files = [...MODULE_DIRS.flatMap(listJsFiles), ...MODULE_FILES];
  const imports = Object.fromEntries(files.map((file) => [`/${file}`, assetUrl(`/${file}`)]));
  // "<" can't appear in module paths, but keep the inline JSON safe regardless.
  const json = JSON.stringify({ imports }).replace(/</g, "\u003c");
  importMapCache = { builtAt: now, json };
  return json;
}
