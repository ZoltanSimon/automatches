// matches table: fixture summaries, head-to-head and per-team match lists.
import pool from "../config.js";
import { allDBTeams, getCatalogLeague, getTeamById } from "../lib/catalog.js";
import { normalizeLeagueConfig, normalizeSeasonValue } from "../lib/league-season.js";
import { serializeFixtureDate, unwrapMatchPayload } from "../lib/match-details-mapper.js";
import { markPlayerPositionSeasonsDirty } from "./player-positions.js";
import { FINISHED_MATCH_STATUSES, toDbDateTime } from "./shared.js";

function matchNeutralValue(match) {
  const value = match?.fixture?.neutral;
  if (value === true || value === 1 || value === "1" || value === "true") {
    return 1;
  }
  if (value === false || value === 0 || value === "0" || value === "false") {
    return 0;
  }
  return null;
}

let matchesNeutralColumnPromise = null;

export async function ensureMatchesNeutralColumn() {
  if (!matchesNeutralColumnPromise) {
    matchesNeutralColumnPromise = (async () => {
      try {
        await pool.query("ALTER TABLE matches ADD COLUMN neutral TINYINT(1) NULL DEFAULT NULL");
      } catch (error) {
        const duplicateColumn = error?.code === "ER_DUP_FIELDNAME" || error?.errno === 1060;
        const missingTable = error?.code === "ER_NO_SUCH_TABLE" || error?.errno === 1146;
        if (!duplicateColumn) {
          matchesNeutralColumnPromise = null;
        }
        if (!duplicateColumn && !missingTable) {
          throw error;
        }
      }
    })();
  }

  return matchesNeutralColumnPromise;
}

export async function ensureMatchesTable() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS matches (
      id INT PRIMARY KEY,
      league_id INT NOT NULL,
      season INT NOT NULL,
      round VARCHAR(100),
      home_team_id INT NOT NULL,
      away_team_id INT NOT NULL,
      match_date DATETIME NOT NULL,
      status VARCHAR(20) NOT NULL,
      home_score INT,
      away_score INT,
      neutral TINYINT(1) NULL DEFAULT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      INDEX idx_league_season (league_id, season),
      INDEX idx_match_date (match_date)
    )
  `);
  await ensureMatchesNeutralColumn();
}

export async function upsertMatchSummaries(matchPayloads, { skipExistingFinished = false } = {}) {
  const matches = (Array.isArray(matchPayloads) ? matchPayloads : [matchPayloads])
    .map((payload) => unwrapMatchPayload(payload))
    .filter(Boolean);

  if (matches.length === 0) {
    return { importedMatches: 0, skippedFinishedMatches: 0 };
  }

  await ensureMatchesNeutralColumn();

  const fixtureIDs = matches
    .map((match) => Number(match?.fixture?.id))
    .filter((fixtureID) => Number.isFinite(fixtureID));
  const finishedFixtureIDs = new Set();
  // Status and season before this save, to see which seasons' position counts change.
  const previousRows = new Map();

  if (fixtureIDs.length > 0) {
    const [existingMatches] = await pool.query(
      "SELECT id, status, season FROM matches WHERE id IN (?)",
      [fixtureIDs],
    );

    for (const row of existingMatches) {
      previousRows.set(Number(row.id), row);
      if (FINISHED_MATCH_STATUSES.has(row.status)) {
        finishedFixtureIDs.add(Number(row.id));
      }
    }
  }

  const changedPositionSeasons = new Set();

  let importedMatches = 0;
  let skippedFinishedMatches = 0;

  for (const match of matches) {
    const fixtureID = Number(match?.fixture?.id);
    if (!Number.isFinite(fixtureID)) {
      continue;
    }

    if (skipExistingFinished && finishedFixtureIDs.has(fixtureID)) {
      skippedFinishedMatches += 1;
      continue;
    }

    await pool.query(
      `INSERT INTO matches
    (id, league_id, season, round, home_team_id, away_team_id, match_date, status, home_score, away_score, neutral)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON DUPLICATE KEY UPDATE
      league_id = VALUES(league_id),
      season = VALUES(season),
      round = VALUES(round),
      home_team_id = VALUES(home_team_id),
      away_team_id = VALUES(away_team_id),
      match_date = VALUES(match_date),
      status = VALUES(status),
      home_score = VALUES(home_score),
      away_score = VALUES(away_score),
      neutral = VALUES(neutral)`,
      [
        fixtureID,
        match.league?.id,
        match.league?.season,
        match.league?.round,
        match.teams?.home?.id,
        match.teams?.away?.id,
        toDbDateTime(match.fixture?.date),
        match.fixture?.status?.short,
        match.goals?.home,
        match.goals?.away,
        matchNeutralValue(match),
      ],
    );
    importedMatches += 1;

    // A match that turns finished (or moves season) changes that season's position counts,
    // even when its lineups were saved before kickoff and the details save is skipped.
    const previous = previousRows.get(fixtureID);
    const wasFinished = Boolean(previous) && FINISHED_MATCH_STATUSES.has(previous.status);
    const isFinished = FINISHED_MATCH_STATUSES.has(match.fixture?.status?.short);
    const season = Number(match.league?.season);
    if (wasFinished !== isFinished || (previous && Number(previous.season) !== season)) {
      if (wasFinished) changedPositionSeasons.add(Number(previous.season));
      if (isFinished) changedPositionSeasons.add(season);
    }
  }

  await markPlayerPositionSeasonsDirty([...changedPositionSeasons]);

  return { importedMatches, skippedFinishedMatches };
}

export async function getLeagueFromDb(leagueIDs) {
  leagueIDs = Array.isArray(leagueIDs) ? leagueIDs : [leagueIDs];
  const leagueConfigs = leagueIDs
    .map(normalizeLeagueConfig)
    .filter(({ leagueID, season }) => Number.isFinite(leagueID) && season !== null);

  if (leagueConfigs.length === 0) {
    return [];
  }

  try {
    const placeholders = leagueConfigs
      .map(() => "(league_id = ? AND season = ?)")
      .join(" OR ");
    const params = leagueConfigs.flatMap(({ leagueID, season }) => [
      leagueID,
      season,
    ]);

    const [rows] = await pool.query(
      `SELECT id AS fixtureId, league_id, season, round, home_team_id, away_team_id, match_date, status, home_score, away_score
       FROM matches
       WHERE (${placeholders})
       ORDER BY match_date ASC`,
      params,
    );

    return rows.map(fixtureFromMatchRow);
  } catch (e) {
    console.error(
      `❌ Failed to load leagues ${leagueIDs.join(", ")} from DB:`,
      e,
    );
    return [];
  }
}

function fixtureFromMatchRow(r) {
  return {
    fixture: {
      id: r.fixtureId,
      date: serializeFixtureDate(r.match_date),
      status: { short: r.status },
    },
    league: {
      id: r.league_id,
      season: r.season,
      round: r.round,
      name: getCatalogLeague(r.league_id)?.name ?? null,
      country: getCatalogLeague(r.league_id)?.country ?? null,
    },
    teams: {
      home: {
        id: r.home_team_id,
        name: getTeamById(r.home_team_id)?.name || "Unknown",
      },
      away: {
        id: r.away_team_id,
        name: getTeamById(r.away_team_id)?.name || "Unknown",
      },
    },
    goals: {
      home: r.home_score,
      away: r.away_score,
    },
  };
}

// Finished meetings between two teams across all seasons, newest first.
export async function getHeadToHeadFixturesFromDb(teamA, teamB, { beforeDate = null, excludeId = null, limit = 10 } = {}) {
  const a = Number(teamA);
  const b = Number(teamB);
  if (!Number.isFinite(a) || !Number.isFinite(b)) {
    return [];
  }

  const conditions = [
    "((home_team_id = ? AND away_team_id = ?) OR (home_team_id = ? AND away_team_id = ?))",
    "status IN (?)",
  ];
  const params = [a, b, b, a, [...FINISHED_MATCH_STATUSES]];

  if (beforeDate) {
    conditions.push("match_date < ?");
    params.push(toDbDateTime(beforeDate));
  }
  if (excludeId != null) {
    conditions.push("id <> ?");
    params.push(Number(excludeId));
  }
  params.push(Number(limit) || 10);

  try {
    const [rows] = await pool.query(
      `SELECT id AS fixtureId, league_id, season, round, home_team_id, away_team_id, match_date, status, home_score, away_score
       FROM matches
       WHERE ${conditions.join(" AND ")}
       ORDER BY match_date DESC
       LIMIT ?`,
      params,
    );

    return rows.map(fixtureFromMatchRow);
  } catch (e) {
    console.error(`❌ Failed to load head to head for ${a} vs ${b}:`, e);
    return [];
  }
}

// Date of each team's most recent finished match before the given date, any competition.
export async function getLastMatchDatesBeforeFromDb(teamIds, beforeDate, excludeId = null) {
  const ids = [...new Set((Array.isArray(teamIds) ? teamIds : [teamIds]).map(Number).filter(Number.isFinite))];
  const lastDates = new Map();
  if (ids.length === 0 || !beforeDate) {
    return lastDates;
  }

  const sideQuery = (column) => `
    SELECT ${column} AS team_id, match_date
    FROM matches
    WHERE ${column} IN (?) AND status IN (?) AND match_date < ? AND id <> ?`;
  const sideParams = [ids, [...FINISHED_MATCH_STATUSES], toDbDateTime(beforeDate), Number(excludeId) || 0];

  try {
    const [rows] = await pool.query(
      `SELECT team_id, MAX(match_date) AS last_date
       FROM (${sideQuery("home_team_id")} UNION ALL ${sideQuery("away_team_id")}) AS team_matches
       GROUP BY team_id`,
      [...sideParams, ...sideParams],
    );
    for (const row of rows) {
      lastDates.set(Number(row.team_id), serializeFixtureDate(row.last_date));
    }
  } catch (e) {
    console.error(`❌ Failed to load last match dates for ${ids.join(", ")}:`, e);
  }
  return lastDates;
}

export async function getLeagueSeasonConfigsFromMatches(leagueIDs) {
  const ids = (Array.isArray(leagueIDs) ? leagueIDs : [leagueIDs])
    .map((id) => Number(id))
    .filter((id) => Number.isFinite(id));

  if (ids.length === 0) {
    return [];
  }

  try {
    const [rows] = await pool.query(
      `SELECT DISTINCT league_id AS leagueID, season
       FROM matches
       WHERE league_id IN (?)
       ORDER BY league_id ASC, season DESC`,
      [ids],
    );

    return rows
      .map((row) => ({
        leagueID: Number(row.leagueID),
        season: normalizeSeasonValue(row.season),
      }))
      .filter(({ leagueID, season }) => Number.isFinite(leagueID) && season !== null);
  } catch (error) {
    console.error("Error loading league season configs from matches table:", error);
    return [];
  }
}

export async function getAllTeamMatchesFromDb(teams) {
  try {
    const [rows] = await pool.query(
      `SELECT id AS fixtureId, league_id, season, round, home_team_id, away_team_id, match_date, status, home_score, away_score
       FROM matches
       WHERE home_team_id IN (?) 
          OR away_team_id IN (?)
       ORDER BY match_date ASC`,
      [teams, teams],
    );

    return rows;
  } catch (err) {
    console.error(err);
    throw err;
  }
}

export async function getAllMatchesFromDbUntilDate(givenDate) {
  try {
    const [rows] = await pool.query(
      `SELECT id AS fixtureId, league_id, season, round, home_team_id, away_team_id, match_date, status, home_score, away_score
       FROM matches
        WHERE match_date < ? AND status <> 'PST'
       ORDER BY match_date ASC`,
      [givenDate],
    );

    const teamNameById = new Map((allDBTeams || []).map((team) => [team.ID, team.name]));

    return rows.map((r) => ({
      fixtureId: r.fixtureId,
      fixtureDate: r.match_date,
      fixtureStatus: r.status,
      leagueId: r.league_id,
      leagueSeason: r.season,
      leagueRound: r.round,
      homeTeamId: r.home_team_id,
      homeTeamName: teamNameById.get(r.home_team_id) || "Unknown",
      awayTeamId: r.away_team_id,
      awayTeamName: teamNameById.get(r.away_team_id) || "Unknown",
      homeGoals: r.home_score,
      awayGoals: r.away_score,
    }));
  } catch (e) {
    console.error(`❌ Failed to load all matches from DB:`, e);
    return [];
  }
}

export async function getAllMatchesFromDb() {
  try {
    const [rows] = await pool.query(
      `SELECT id AS fixtureId, league_id, season, round, home_team_id, away_team_id, match_date, status, home_score, away_score
       FROM matches
       WHERE status <> 'PST'
       ORDER BY match_date ASC`,
    );

    const teamNameById = new Map((allDBTeams || []).map((team) => [team.ID, team.name]));

    return rows.map((r) => ({
      fixtureId: r.fixtureId,
      fixtureDate: r.match_date,
      fixtureStatus: r.status,
      leagueId: r.league_id,
      leagueSeason: r.season,
      leagueRound: r.round,
      homeTeamId: r.home_team_id,
      homeTeamName: teamNameById.get(r.home_team_id) || "Unknown",
      awayTeamId: r.away_team_id,
      awayTeamName: teamNameById.get(r.away_team_id) || "Unknown",
      homeGoals: r.home_score,
      awayGoals: r.away_score,
    }));
  } catch (e) {
    console.error(`❌ Failed to load all matches from DB:`, e);
    return [];
  }
}
