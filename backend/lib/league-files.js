import path from "path";
import { access, readFile } from "fs/promises";

// League fixture files live in leaguesDir as "{leagueID}_{season}.json".
//
// Until December 2026 the current season was saved without a suffix ("39.json") and
// only older seasons got one. Changing CURRENT_SEASON then silently re-labelled that
// file as the new season. Every season is now written with its suffix. Files in the
// old format are still read, but only for the season stored inside them, so a
// season bump can never misread them. scripts/migrate-league-files.js renames them.

export function leagueSeasonFileName(leagueID, season) {
  return `${Number(leagueID)}_${Number(season)}.json`;
}

export function legacyLeagueFileName(leagueID) {
  return `${Number(leagueID)}.json`;
}

/** Fixtures array from a league file payload (API response object or bare array). */
export function leagueFileMatches(payload) {
  if (Array.isArray(payload?.response)) {
    return payload.response;
  }
  return Array.isArray(payload) ? payload : [];
}

/** Season stored inside a league file payload, or null when it holds no fixtures. */
export function leagueFileSeason(payload) {
  const season = Number(leagueFileMatches(payload)[0]?.league?.season);
  return Number.isFinite(season) ? season : null;
}

async function fileExists(filePath) {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
}

async function readJson(filePath) {
  return JSON.parse(await readFile(filePath, "utf8"));
}

/**
 * Reads the fixtures file for one league season, or returns null when there is none.
 * Falls back to an old-format "{leagueID}.json" only when the season inside it matches.
 * legacySeasonCache (a Map) lets a caller checking many seasons parse each old file once.
 */
export async function readLeagueSeasonFile(leaguesDir, leagueID, season, { legacySeasonCache } = {}) {
  const located = await findLeagueSeasonFile(leaguesDir, leagueID, season, { legacySeasonCache });
  return located ? readJson(located) : null;
}

/** Path of the file holding this league season, or null. Same fallback as readLeagueSeasonFile. */
export async function findLeagueSeasonFile(leaguesDir, leagueID, season, { legacySeasonCache } = {}) {
  const current = path.join(leaguesDir, leagueSeasonFileName(leagueID, season));
  if (await fileExists(current)) {
    return current;
  }

  const legacy = path.join(leaguesDir, legacyLeagueFileName(leagueID));
  const legacySeason = await readLegacySeason(legacy, legacySeasonCache);
  return legacySeason !== null && legacySeason === Number(season) ? legacy : null;
}

async function readLegacySeason(filePath, cache) {
  if (cache?.has(filePath)) {
    return cache.get(filePath);
  }

  let season = null;
  if (await fileExists(filePath)) {
    try {
      season = leagueFileSeason(await readJson(filePath));
    } catch (error) {
      console.warn(`Could not read old-format league file ${filePath}:`, error.message);
    }
  }
  cache?.set(filePath, season);
  return season;
}
