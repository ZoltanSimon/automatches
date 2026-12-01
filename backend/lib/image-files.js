// Which image files exist under images/, so templates can skip broken <img> fallbacks.
// Each folder listing is cached and re-read at most every 10 minutes.
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const imagesRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), "../../images");
const CACHE_MS = 10 * 60 * 1000;
const cache = new Map();

function fileSet(folder) {
  const cached = cache.get(folder);
  if (cached && Date.now() - cached.loadedAt < CACHE_MS) return cached.files;
  let files;
  try {
    files = new Set(fs.readdirSync(path.join(imagesRoot, folder)));
  } catch {
    files = new Set();
  }
  cache.set(folder, { files, loadedAt: Date.now() });
  return files;
}

export const hasPlayerPicture = (id) => Boolean(Number(id)) && fileSet("player-pictures").has(`${id}.png`);
export const hasLogo = (id) => Boolean(Number(id)) && fileSet("logos").has(`${id}.png`);
