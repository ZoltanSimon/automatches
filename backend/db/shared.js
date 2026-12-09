// Small helpers shared by the backend/db modules. Not re-exported from data-access.js.
import pool from "../config.js";

export const FINISHED_MATCH_STATUSES = new Set(["FT", "AET", "PEN"]);

export function dbQuery(conn) {
  return conn ?? pool;
}

// ISO fixture date ("2026-10-11T08:00:00+00:00") to a DATETIME literal.
export function toDbDateTime(date) {
  return String(date ?? "").replace("T", " ").slice(0, 19);
}

export function chunkIds(ids, size) {
  const chunks = [];
  for (let i = 0; i < ids.length; i += size) {
    chunks.push(ids.slice(i, i + size));
  }
  return chunks;
}

export function normalizeMatchIds(ids) {
  const source = ids === undefined || ids === null ? [] : Array.isArray(ids) ? ids : [ids];
  return [...new Set(source.map((id) => Number(id)).filter((id) => Number.isFinite(id)))];
}

export function chunkRows(items, size) {
  const chunks = [];
  for (let i = 0; i < items.length; i += size) {
    chunks.push(items.slice(i, i + size));
  }
  return chunks;
}

// ---- Player positions ----
// player_position: starts per player, competition season (matches.season), played season
// (the July-June football season of the match date, e.g. 2026 = 2026-2027), scope (club/nt)
// and role code, rebuilt from match_details lineups (never incremented). Rebuilds replace
// whole competition seasons; the site groups and weights by played season.
// player_position_dirty: competition seasons whose lineups changed since the last rebuild;
// any process saving match details marks them, and the server rebuilds them
// (backend/services/player-position-service.js).
