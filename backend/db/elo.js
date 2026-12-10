// Elo tables: per-match Elo rows, team ratings and rankings.
import pool from "../config.js";
import { ensureMatchesNeutralColumn } from "./matches.js";
import { FINISHED_MATCH_STATUSES, chunkRows, dbQuery } from "./shared.js";

let eloTablesPromise = null;

export async function ensureEloTables() {
  if (!eloTablesPromise) {
    eloTablesPromise = (async () => {
      try {
        await ensureMatchesNeutralColumn();
        await pool.query(`
        CREATE TABLE IF NOT EXISTS team_elo (
          team_id INT NOT NULL,
          scope ENUM('club', 'nt') NOT NULL,
          elo DECIMAL(10, 4) NOT NULL DEFAULT 1500,
          matches_played INT NOT NULL DEFAULT 0,
          last_match_id INT NULL,
          last_match_date DATETIME NULL,
          updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
          PRIMARY KEY (team_id, scope)
        )
      `);
        await pool.query(`
        CREATE TABLE IF NOT EXISTS match_elo (
          match_id INT PRIMARY KEY,
          scope ENUM('club', 'nt') NOT NULL,
          home_elo_before DECIMAL(10, 4) NOT NULL,
          away_elo_before DECIMAL(10, 4) NOT NULL,
          home_elo_after DECIMAL(10, 4) NOT NULL,
          away_elo_after DECIMAL(10, 4) NOT NULL,
          k_factor DECIMAL(6, 2) NOT NULL,
          importance_band VARCHAR(40) NOT NULL,
          home_advantage DECIMAL(6, 2) NOT NULL,
          neutral TINYINT(1) NOT NULL DEFAULT 0,
          expected_home DECIMAL(8, 6) NOT NULL,
          match_date DATETIME NOT NULL,
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
          INDEX idx_match_elo_scope_date (scope, match_date)
        )
      `);
      } catch (error) {
        eloTablesPromise = null;
        throw error;
      }
    })();
  }

  return eloTablesPromise;
}

export async function getFinishedMatchesForElo({ seasonFloor, scope = null, matchIds = null } = {}) {
  await ensureEloTables();
  const where = [
    "m.status IN (?)",
    "m.home_score IS NOT NULL",
    "m.away_score IS NOT NULL",
  ];
  const params = [[...FINISHED_MATCH_STATUSES]];

  if (Number.isFinite(Number(seasonFloor))) {
    where.push("m.season >= ?");
    params.push(Number(seasonFloor));
  }

  if (scope === "nt") {
    where.push("l.type = 'nt'");
  } else if (scope === "club") {
    where.push("l.type IN ('league', 'cup')");
  }

  if (Array.isArray(matchIds) && matchIds.length > 0) {
    where.push("m.id IN (?)");
    params.push(matchIds.map((id) => Number(id)).filter(Number.isFinite));
  }

  const [rows] = await pool.query(
    `SELECT
       m.id,
       m.league_id,
       m.season,
       m.round,
       m.home_team_id,
       m.away_team_id,
       m.match_date,
       m.status,
       m.home_score,
       m.away_score,
       m.neutral,
       l.type AS league_type,
       l.name AS league_name
     FROM matches m
     INNER JOIN League l ON l.id = m.league_id
     WHERE ${where.join(" AND ")}
     ORDER BY m.match_date ASC, m.id ASC`,
    params,
  );

  return rows;
}

export async function getProcessedEloMatchIds(matchIds) {
  const rowsById = await getMatchEloRowsByIds(matchIds);
  return new Set(rowsById.keys());
}

export async function getMatchEloRowsByIds(matchIds) {
  const ids = (Array.isArray(matchIds) ? matchIds : [])
    .map((id) => Number(id))
    .filter(Number.isFinite);
  if (ids.length === 0) {
    return new Map();
  }

  await ensureEloTables();
  const [rows] = await pool.query(
    `SELECT match_id, home_elo_before, away_elo_before, home_elo_after, away_elo_after,
            k_factor, home_advantage
     FROM match_elo WHERE match_id IN (?)`,
    [ids],
  );
  return new Map(rows.map((row) => [Number(row.match_id), row]));
}

export async function getUnprocessedFinishedEloMatchIds({ seasonFloor, scope = null } = {}) {
  await ensureEloTables();
  const where = [
    "m.status IN (?)",
    "m.home_score IS NOT NULL",
    "m.away_score IS NOT NULL",
    "e.match_id IS NULL",
  ];
  const params = [[...FINISHED_MATCH_STATUSES]];

  if (Number.isFinite(Number(seasonFloor))) {
    where.push("m.season >= ?");
    params.push(Number(seasonFloor));
  }

  if (scope === "nt") {
    where.push("l.type = 'nt'");
  } else if (scope === "club") {
    where.push("l.type IN ('league', 'cup')");
  }

  const [rows] = await pool.query(
    `SELECT m.id
     FROM matches m
     INNER JOIN League l ON l.id = m.league_id
     LEFT JOIN match_elo e ON e.match_id = m.id
     WHERE ${where.join(" AND ")}
     ORDER BY m.match_date ASC, m.id ASC`,
    params,
  );
  return rows.map((row) => Number(row.id)).filter(Number.isFinite);
}

export async function getMaxMatchEloDate(scope) {
  const [rows] = await pool.query(
    "SELECT MAX(match_date) AS max_date FROM match_elo WHERE scope = ?",
    [scope],
  );
  return rows[0]?.max_date ?? null;
}

export async function loadTeamEloRows(scope = null) {
  await ensureEloTables();
  if (scope) {
    const [rows] = await pool.query(
      "SELECT team_id, scope, elo, matches_played, last_match_id, last_match_date FROM team_elo WHERE scope = ?",
      [scope],
    );
    return rows;
  }

  const [rows] = await pool.query(
    "SELECT team_id, scope, elo, matches_played, last_match_id, last_match_date FROM team_elo",
  );
  return rows;
}

export async function getTeamEloMap() {
  const rows = await loadTeamEloRows();
  const byTeam = new Map();

  for (const row of rows) {
    const teamId = Number(row.team_id);
    const existing = byTeam.get(teamId) ?? { club: null, nt: null };
    const elo = Number(row.elo);
    existing[row.scope] = Number.isFinite(elo) ? elo : null;
    byTeam.set(teamId, existing);
  }

  return byTeam;
}

export async function getTeamEloForTeam(teamID) {
  const teamId = Number(teamID);
  if (!Number.isFinite(teamId)) {
    return { club: null, nt: null };
  }

  const [rows] = await pool.query(
    "SELECT scope, elo, matches_played, last_match_id, last_match_date FROM team_elo WHERE team_id = ?",
    [teamId],
  );
  const result = { club: null, nt: null };
  for (const row of rows) {
    result[row.scope] = {
      elo: Number(row.elo),
      matchesPlayed: Number(row.matches_played),
      lastMatchId: row.last_match_id,
      lastMatchDate: row.last_match_date,
    };
  }
  return result;
}

function sideElo(row, teamId, phase) {
  const isHome = Number(row.home_team_id) === Number(teamId);
  const before = isHome ? row.home_elo_before : row.away_elo_before;
  const after = isHome ? row.home_elo_after : row.away_elo_after;
  return Number(phase === "before" ? before : after);
}

export async function getMatchEloByMatchId(matchID) {
  const matchId = Number(matchID);
  if (!Number.isFinite(matchId)) {
    return null;
  }

  await ensureEloTables();
  const [rows] = await pool.query(
    `SELECT e.match_id, e.scope, e.home_elo_before, e.away_elo_before,
            e.home_elo_after, e.away_elo_after, e.match_date,
            m.home_team_id, m.away_team_id
     FROM match_elo e
     INNER JOIN matches m ON m.id = e.match_id
     WHERE e.match_id = ?
     LIMIT 1`,
    [matchId],
  );
  return rows[0] ?? null;
}

export async function getTeamEloMonthChange(teamID, scope = "club") {
  const teamId = Number(teamID);
  const normalizedScope = scope === "nt" ? "nt" : "club";
  if (!Number.isFinite(teamId)) {
    return null;
  }

  await ensureEloTables();
  const ratings = await getTeamEloForTeam(teamId);
  const current = Number(ratings?.[normalizedScope]?.elo);
  if (!Number.isFinite(current)) {
    return null;
  }

  const [beforeRows] = await pool.query(
    `SELECT e.home_elo_before, e.away_elo_before, e.home_elo_after, e.away_elo_after,
            m.home_team_id, m.away_team_id
     FROM match_elo e
     INNER JOIN matches m ON m.id = e.match_id
     WHERE e.scope = ?
       AND (m.home_team_id = ? OR m.away_team_id = ?)
       AND e.match_date <= DATE_SUB(NOW(), INTERVAL 30 DAY)
     ORDER BY e.match_date DESC, e.match_id DESC
     LIMIT 1`,
    [normalizedScope, teamId, teamId],
  );

  let baseline = null;
  if (beforeRows[0]) {
    baseline = sideElo(beforeRows[0], teamId, "after");
  } else {
    const [windowRows] = await pool.query(
      `SELECT e.home_elo_before, e.away_elo_before, e.home_elo_after, e.away_elo_after,
              m.home_team_id, m.away_team_id
       FROM match_elo e
       INNER JOIN matches m ON m.id = e.match_id
       WHERE e.scope = ?
         AND (m.home_team_id = ? OR m.away_team_id = ?)
         AND e.match_date > DATE_SUB(NOW(), INTERVAL 30 DAY)
       ORDER BY e.match_date ASC, e.match_id ASC
       LIMIT 1`,
      [normalizedScope, teamId, teamId],
    );
    if (windowRows[0]) {
      baseline = sideElo(windowRows[0], teamId, "before");
    }
  }

  if (!Number.isFinite(baseline)) {
    return null;
  }

  return {
    scope: normalizedScope,
    current,
    previous: baseline,
  };
}

export async function getEloRankings(scope, limit = 50) {
  const normalizedScope = scope === "nt" ? "nt" : "club";
  const take = Math.min(Math.max(Number(limit) || 50, 1), 500);
  const [rows] = await pool.query(
    `SELECT e.team_id, e.scope, e.elo, e.matches_played, t.name
     FROM team_elo e
     LEFT JOIN Team t ON t.ID = e.team_id
     WHERE e.scope = ?
     ORDER BY e.elo DESC
     LIMIT ?`,
    [normalizedScope, take],
  );
  return rows;
}

export async function clearEloTables(scope = null, conn = null) {
  await ensureEloTables();
  const db = dbQuery(conn);
  if (scope === "club" || scope === "nt") {
    await db.query("DELETE FROM match_elo WHERE scope = ?", [scope]);
    await db.query("DELETE FROM team_elo WHERE scope = ?", [scope]);
    return;
  }

  await db.query("DELETE FROM match_elo");
  await db.query("DELETE FROM team_elo");
}

export async function replaceEloResults({ teamRows, matchRows }, conn = null) {
  await ensureEloTables();
  if (!conn) {
    const owned = await pool.getConnection();
    try {
      await owned.beginTransaction();
      await replaceEloResults({ teamRows, matchRows }, owned);
      await owned.commit();
    } catch (error) {
      try {
        await owned.rollback();
      } catch {
        // The original error is more useful if rollback also fails.
      }
      throw error;
    } finally {
      owned.release();
    }
    return;
  }

  const db = dbQuery(conn);

  const teams = Array.isArray(teamRows) ? teamRows : [];
  const matches = Array.isArray(matchRows) ? matchRows : [];

  for (const chunk of chunkRows(teams, 200)) {
    const placeholders = chunk.map(() => "(?, ?, ?, ?, ?, ?)").join(", ");
    const params = chunk.flatMap((row) => [
      row.team_id,
      row.scope,
      row.elo,
      row.matches_played,
      row.last_match_id,
      row.last_match_date,
    ]);
    await db.query(
      `INSERT INTO team_elo
        (team_id, scope, elo, matches_played, last_match_id, last_match_date)
       VALUES ${placeholders}
       ON DUPLICATE KEY UPDATE
         elo = VALUES(elo),
         matches_played = VALUES(matches_played),
         last_match_id = VALUES(last_match_id),
         last_match_date = VALUES(last_match_date)`,
      params,
    );
  }

  for (const chunk of chunkRows(matches, 200)) {
    const placeholders = chunk.map(() => "(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").join(", ");
    const params = chunk.flatMap((row) => [
      row.match_id,
      row.scope,
      row.home_elo_before,
      row.away_elo_before,
      row.home_elo_after,
      row.away_elo_after,
      row.k_factor,
      row.importance_band,
      row.home_advantage,
      row.neutral,
      row.expected_home,
      row.match_date,
    ]);
    await db.query(
      `INSERT INTO match_elo
        (match_id, scope, home_elo_before, away_elo_before, home_elo_after, away_elo_after,
         k_factor, importance_band, home_advantage, neutral, expected_home, match_date)
       VALUES ${placeholders}
       ON DUPLICATE KEY UPDATE
         home_elo_before = VALUES(home_elo_before),
         away_elo_before = VALUES(away_elo_before),
         home_elo_after = VALUES(home_elo_after),
         away_elo_after = VALUES(away_elo_after),
         k_factor = VALUES(k_factor),
         importance_band = VALUES(importance_band),
         home_advantage = VALUES(home_advantage),
         neutral = VALUES(neutral),
         expected_home = VALUES(expected_home),
         match_date = VALUES(match_date)`,
      params,
    );
  }
}

export async function replaceEloScopeResults({ scope = null, teamRows, matchRows }) {
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    await clearEloTables(scope, conn);
    await replaceEloResults({ teamRows, matchRows }, conn);
    await conn.commit();
  } catch (error) {
    try {
      await conn.rollback();
    } catch {
      // The original error is more useful if rollback also fails.
    }
    throw error;
  } finally {
    conn.release();
  }
}
