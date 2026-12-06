// Tables and queries behind the FotMob jobs (club map, match data retries, transfers).
import pool from "./config.js";
import { DAY_MS } from "./lib/transfer-matching.js";

let schemaPromise = null;

// Creates the FotMob tables on first use. Safe to call repeatedly.
export function ensureFotmobSchema() {
  if (!schemaPromise) {
    schemaPromise = (async () => {
      // Our fixture -> FotMob fixture. The club map is derived from these pairs (see loadFotmobTeamMap).
      await pool.query(`CREATE TABLE IF NOT EXISTS fotmob_match_map (
        match_id INT NOT NULL PRIMARY KEY,
        fotmob_match_id INT NOT NULL,
        fotmob_league_id INT NULL,
        home_fotmob_id INT NULL,
        away_fotmob_id INT NULL,
        confidence DECIMAL(4,3) NULL,
        source VARCHAR(16) NOT NULL DEFAULT 'league',
        updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        KEY idx_fotmob_match (fotmob_match_id)
      )`);
      // Which FotMob league seasons have been paired. Past seasons are paired once (final = 1).
      await pool.query(`CREATE TABLE IF NOT EXISTS fotmob_league_sync (
        league_id INT NOT NULL,
        fotmob_season VARCHAR(40) NOT NULL,
        season INT NULL,
        final TINYINT(1) NOT NULL DEFAULT 0,
        fixtures INT NOT NULL DEFAULT 0,
        paired INT NOT NULL DEFAULT 0,
        synced_at DATETIME NOT NULL,
        PRIMARY KEY (league_id, fotmob_season)
      )`);
      // Kept apart from match_details on purpose: a match_details row means "details hydrated".
      await pool.query(`CREATE TABLE IF NOT EXISTS fotmob_match_attempts (
        match_id INT NOT NULL PRIMARY KEY,
        attempts INT NOT NULL DEFAULT 0,
        tried_at DATETIME NULL,
        last_error VARCHAR(255) NULL
      )`);
      await pool.query(`CREATE TABLE IF NOT EXISTS fotmob_player_map (
        fotmob_player_id INT NOT NULL PRIMARY KEY,
        player_id INT NOT NULL,
        updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        KEY idx_player (player_id)
      )`);
      await addColumnIfMissing("Team", "fotmob_transfers_updated", "DATETIME NULL");
    })().catch((error) => {
      schemaPromise = null;
      throw error;
    });
  }
  return schemaPromise;
}

export async function addColumnIfMissing(table, column, definition) {
  try {
    await pool.query(`ALTER TABLE \`${table}\` ADD COLUMN \`${column}\` ${definition}`);
  } catch (error) {
    if (error?.code !== "ER_DUP_FIELDNAME" && error?.errno !== 1060) {
      throw error;
    }
  }
}

// ---------------------------------------------------------------------------------------------
// Club map

// Picks, for each key, the value seen most often, and only when it was seen at least twice and
// clearly more than any rival (runner-up below a third of it). Rows: { key, value, seen }.
export function resolveMajority(rows) {
  const byKey = new Map();
  for (const { key, value, seen } of rows) {
    if (!byKey.has(key)) byKey.set(key, []);
    byKey.get(key).push({ value, seen: Number(seen) });
  }
  const resolved = new Map();
  for (const [key, options] of byKey) {
    options.sort((a, b) => b.seen - a.seen);
    const [best, runnerUp] = options;
    if (best.seen >= 2 && (!runnerUp || runnerUp.seen * 3 < best.seen)) {
      resolved.set(key, best.value);
    }
  }
  return resolved;
}

// { toFotmob: Map(ourTeamId -> fotmobTeamId), fromFotmob: Map(fotmobTeamId -> ourTeamId) }
export async function loadFotmobTeamMap() {
  await ensureFotmobSchema();
  const [rows] = await pool.query(`
    SELECT team_id, fotmob_team_id, COUNT(*) AS seen FROM (
      SELECT m.home_team_id AS team_id, f.home_fotmob_id AS fotmob_team_id
      FROM fotmob_match_map f JOIN matches m ON m.id = f.match_id
      WHERE f.home_fotmob_id IS NOT NULL
      UNION ALL
      SELECT m.away_team_id, f.away_fotmob_id
      FROM fotmob_match_map f JOIN matches m ON m.id = f.match_id
      WHERE f.away_fotmob_id IS NOT NULL
    ) sightings
    GROUP BY team_id, fotmob_team_id`);
  const pairs = rows.map((row) => ({ team: Number(row.team_id), fotmob: Number(row.fotmob_team_id), seen: Number(row.seen) }));
  return {
    toFotmob: resolveMajority(pairs.map(({ team, fotmob, seen }) => ({ key: team, value: fotmob, seen }))),
    fromFotmob: resolveMajority(pairs.map(({ team, fotmob, seen }) => ({ key: fotmob, value: team, seen }))),
  };
}

// Our fixtures of one league season, with team names, for pairing.
export async function getLeagueSeasonFixtures(leagueId, season) {
  const [rows] = await pool.query(
    `SELECT m.id, m.match_date, m.status, m.home_team_id, m.away_team_id, m.home_score, m.away_score,
            th.name AS home_name, ta.name AS away_name, f.source AS pair_source
     FROM matches m
     JOIN Team th ON th.ID = m.home_team_id
     JOIN Team ta ON ta.ID = m.away_team_id
     LEFT JOIN fotmob_match_map f ON f.match_id = m.id
     WHERE m.league_id = ? AND m.season = ?`,
    [leagueId, season],
  );
  return rows.map((row) => ({
    id: Number(row.id),
    time: new Date(row.match_date).getTime(),
    status: row.status,
    homeId: Number(row.home_team_id),
    awayId: Number(row.away_team_id),
    homeName: row.home_name,
    awayName: row.away_name,
    homeScore: row.home_score,
    awayScore: row.away_score,
    manual: row.pair_source === "manual",
  }));
}

// Which of our seasons a FotMob season is: the one with the most fixtures inside its date span.
// Labels alone don't work: J1's "2026/2027" is our 2027 (API-Football uses the end year there),
// while the Championship's "2026/2027" is our 2026. Returns null when none of ours fall in the span.
export async function findSeasonByDateSpan(leagueId, fromMs, toMs) {
  const [rows] = await pool.query(
    `SELECT season, COUNT(*) AS n FROM matches
     WHERE league_id = ? AND match_date BETWEEN ? AND ?
     GROUP BY season ORDER BY n DESC LIMIT 1`,
    [leagueId, new Date(fromMs - DAY_MS), new Date(toMs + DAY_MS)],
  );
  return rows.length ? Number(rows[0].season) : null;
}

// pairs: [{ matchId, fotmobMatchId, fotmobLeagueId, homeFotmobId, awayFotmobId, confidence, source }]
// A pair saved by hand (source 'manual') is never replaced by an automatic one.
export async function saveFotmobMatchPairs(pairs) {
  if (!pairs.length) return 0;
  await ensureFotmobSchema();
  let saved = 0;
  for (let index = 0; index < pairs.length; index += 500) {
    const chunk = pairs.slice(index, index + 500);
    const [result] = await pool.query(
      `INSERT INTO fotmob_match_map
         (match_id, fotmob_match_id, fotmob_league_id, home_fotmob_id, away_fotmob_id, confidence, source)
       VALUES ?
       ON DUPLICATE KEY UPDATE
         fotmob_match_id = IF(source = 'manual' AND VALUES(source) <> 'manual', fotmob_match_id, VALUES(fotmob_match_id)),
         fotmob_league_id = IF(source = 'manual' AND VALUES(source) <> 'manual', fotmob_league_id, VALUES(fotmob_league_id)),
         home_fotmob_id = IF(source = 'manual' AND VALUES(source) <> 'manual', home_fotmob_id, VALUES(home_fotmob_id)),
         away_fotmob_id = IF(source = 'manual' AND VALUES(source) <> 'manual', away_fotmob_id, VALUES(away_fotmob_id)),
         confidence = IF(source = 'manual' AND VALUES(source) <> 'manual', confidence, VALUES(confidence)),
         source = IF(source = 'manual', source, VALUES(source))`,
      [chunk.map((pair) => [
        pair.matchId, pair.fotmobMatchId, pair.fotmobLeagueId ?? null, pair.homeFotmobId ?? null,
        pair.awayFotmobId ?? null, pair.confidence ?? null, pair.source ?? "league",
      ])],
    );
    saved += result.affectedRows;
  }
  return saved;
}

export async function getFotmobMatchPair(matchId) {
  await ensureFotmobSchema();
  const [rows] = await pool.query("SELECT * FROM fotmob_match_map WHERE match_id = ?", [matchId]);
  return rows[0] ?? null;
}

export async function getFinalSyncedLeagueSeasons() {
  await ensureFotmobSchema();
  const [rows] = await pool.query("SELECT league_id, fotmob_season FROM fotmob_league_sync WHERE final = 1");
  return new Set(rows.map((row) => `${row.league_id}|${row.fotmob_season}`));
}

export async function markLeagueSeasonSynced({ leagueId, fotmobSeason, season, final, fixtures, paired }) {
  await pool.query(
    `INSERT INTO fotmob_league_sync (league_id, fotmob_season, season, final, fixtures, paired, synced_at)
     VALUES (?, ?, ?, ?, ?, ?, NOW())
     ON DUPLICATE KEY UPDATE season = VALUES(season), final = VALUES(final), fixtures = VALUES(fixtures),
       paired = VALUES(paired), synced_at = VALUES(synced_at)`,
    [leagueId, fotmobSeason, season, final ? 1 : 0, fixtures, paired],
  );
}

// ---------------------------------------------------------------------------------------------
// Match data retries

export async function recordFotmobMatchAttempt(matchId, error) {
  await ensureFotmobSchema();
  await pool.query(
    `INSERT INTO fotmob_match_attempts (match_id, attempts, tried_at, last_error)
     VALUES (?, 1, NOW(), ?)
     ON DUPLICATE KEY UPDATE attempts = attempts + 1, tried_at = NOW(), last_error = VALUES(last_error)`,
    [matchId, error ? String(error).slice(0, 255) : null],
  );
}

// ---------------------------------------------------------------------------------------------
// Players

export async function getFotmobPlayerMap(fotmobPlayerIds) {
  await ensureFotmobSchema();
  if (!fotmobPlayerIds.length) return new Map();
  const [rows] = await pool.query(
    "SELECT fotmob_player_id, player_id FROM fotmob_player_map WHERE fotmob_player_id IN (?)",
    [fotmobPlayerIds],
  );
  return new Map(rows.map((row) => [Number(row.fotmob_player_id), Number(row.player_id)]));
}

export async function saveFotmobPlayerIds(pairs) {
  if (!pairs.length) return;
  await ensureFotmobSchema();
  await pool.query(
    `INSERT INTO fotmob_player_map (fotmob_player_id, player_id) VALUES ?
     ON DUPLICATE KEY UPDATE player_id = VALUES(player_id)`,
    [pairs.map(({ fotmobPlayerId, playerId }) => [fotmobPlayerId, playerId])],
  );
}
