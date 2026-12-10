// match_details table: full match payloads, xG and FotmobID links.
import pool from "../config.js";
import { CURRENT_SEASON } from "../../shared/defaults.js";
import { ensureFotmobSchema } from "../fotmob-data-access.js";
import { allDBTeams, getCatalogLeague, getTeamById } from "../lib/catalog.js";
import { normalizeSeasonValue } from "../lib/league-season.js";
import { MATCH_DETAILS_COLUMNS, detailsRowToMatchObject, matchObjectToDetailsRow, serializeFixtureDate } from "../lib/match-details-mapper.js";
import { markPlayerPositionMatchesDirty } from "./player-positions.js";
import { FINISHED_MATCH_STATUSES, chunkIds, normalizeMatchIds } from "./shared.js";

const MATCH_DETAILS_ID_CHUNK_SIZE = 500;

const MATCH_DETAILS_UPDATE_COLUMNS = MATCH_DETAILS_COLUMNS.filter((column) => column !== "match_id");

const MATCH_DETAILS_INSERT_PLACEHOLDERS = MATCH_DETAILS_COLUMNS.map(() => "?").join(", ");

const MATCH_DETAILS_ON_UPDATE = MATCH_DETAILS_UPDATE_COLUMNS
  .map((column) => column === "fotmob"
    ? "fotmob = COALESCE(VALUES(fotmob), fotmob)"
    : `${column} = VALUES(${column})`)
  .join(", ");

let matchDetailsFotmobColumnPromise = null;

export async function ensureMatchDetailsFotmobColumn() {
  if (!matchDetailsFotmobColumnPromise) {
    matchDetailsFotmobColumnPromise = (async () => {
      try {
        await pool.query("ALTER TABLE match_details ADD COLUMN fotmob JSON NULL");
      } catch (error) {
        const duplicateColumn = error?.code === "ER_DUP_FIELDNAME" || error?.errno === 1060;
        const missingTable = error?.code === "ER_NO_SUCH_TABLE" || error?.errno === 1146;
        if (!duplicateColumn) {
          matchDetailsFotmobColumnPromise = null;
        }
        if (!duplicateColumn && !missingTable) {
          throw error;
        }
      }
    })();
  }

  return matchDetailsFotmobColumnPromise;
}

function detailsRowValues(row) {
  return MATCH_DETAILS_COLUMNS.map((column) => row[column] ?? null);
}

function baseFixtureFromDetailsRow(row) {
  const homeTeamId = Number(row.home_team_id);
  const awayTeamId = Number(row.away_team_id);

  return {
    fixture: {
      id: Number(row.match_id),
      date: serializeFixtureDate(row.match_date),
      status: { short: row.match_status },
    },
    league: {
      id: row.league_id,
      season: row.season,
      round: row.round,
      name: getCatalogLeague(row.league_id)?.name ?? null,
      country: getCatalogLeague(row.league_id)?.country ?? null,
    },
    teams: {
      home: {
        id: Number.isFinite(homeTeamId) ? homeTeamId : undefined,
        name: Number.isFinite(homeTeamId) ? getTeamById(homeTeamId)?.name : undefined,
      },
      away: {
        id: Number.isFinite(awayTeamId) ? awayTeamId : undefined,
        name: Number.isFinite(awayTeamId) ? getTeamById(awayTeamId)?.name : undefined,
      },
    },
    goals: {
      home: row.home_score,
      away: row.away_score,
    },
  };
}

export async function getMatchDetailsByIds(ids) {
  const matchIds = normalizeMatchIds(ids);
  if (matchIds.length === 0) {
    return [];
  }

  const detailsById = new Map();

  for (const idChunk of chunkIds(matchIds, MATCH_DETAILS_ID_CHUNK_SIZE)) {
    const [rows] = await pool.query(
      `SELECT d.*,
              m.home_team_id,
              m.away_team_id,
              m.home_score,
              m.away_score,
              m.status AS match_status,
              m.match_date,
              m.league_id,
              m.season,
              m.round
       FROM match_details d
       LEFT JOIN matches m ON m.id = d.match_id
       WHERE d.match_id IN (?)`,
      [idChunk],
    );

    for (const row of rows) {
      const matchObject = detailsRowToMatchObject(row, baseFixtureFromDetailsRow(row));
      if (matchObject?.fixture?.id != null) {
        detailsById.set(Number(row.match_id), matchObject);
      }
    }
  }

  return matchIds
    .map((matchId) => detailsById.get(matchId))
    .filter(Boolean);
}

export async function getMatchDetailsById(id) {
  const [match] = await getMatchDetailsByIds([id]);
  return match ?? null;
}

export async function upsertMatchDetails(matchId, matchObject, { overwrite = false } = {}) {
  await ensureMatchDetailsFotmobColumn();
  const row = matchObjectToDetailsRow(matchPayloadWithId(matchObject, matchId));
  if (!row) {
    throw new Error("Invalid match payload provided for match_details save.");
  }

  const values = detailsRowValues(row);

  if (overwrite) {
    await pool.query(
      `INSERT INTO match_details (${MATCH_DETAILS_COLUMNS.join(", ")})
       VALUES (${MATCH_DETAILS_INSERT_PLACEHOLDERS})
       ON DUPLICATE KEY UPDATE ${MATCH_DETAILS_ON_UPDATE}`,
      values,
    );

    await markPlayerPositionMatchesDirty([row.match_id]);
    return { matchId: row.match_id, saved: true, skipped: false };
  }

  const [result] = await pool.query(
    `INSERT IGNORE INTO match_details (${MATCH_DETAILS_COLUMNS.join(", ")})
     VALUES (${MATCH_DETAILS_INSERT_PLACEHOLDERS})`,
    values,
  );

  const skipped = Number(result?.affectedRows || 0) === 0;
  if (!skipped) {
    await markPlayerPositionMatchesDirty([row.match_id]);
  }
  return {
    matchId: row.match_id,
    saved: !skipped,
    skipped,
  };
}

export async function insertMatchDetailsRows(rows, { overwrite = false } = {}) {
  await ensureMatchDetailsFotmobColumn();
  const validRows = (Array.isArray(rows) ? rows : []).filter((row) => Number.isFinite(Number(row?.match_id)));
  if (validRows.length === 0) {
    return { inserted: 0, skipped: 0 };
  }

  const placeholders = validRows.map(() => `(${MATCH_DETAILS_INSERT_PLACEHOLDERS})`).join(", ");
  const values = validRows.flatMap((row) => detailsRowValues(row));

  const sql = overwrite
    ? `INSERT INTO match_details (${MATCH_DETAILS_COLUMNS.join(", ")})
       VALUES ${placeholders}
       ON DUPLICATE KEY UPDATE ${MATCH_DETAILS_ON_UPDATE}`
    : `INSERT IGNORE INTO match_details (${MATCH_DETAILS_COLUMNS.join(", ")})
       VALUES ${placeholders}`;

  const [result] = await pool.query(sql, values);
  const affectedRows = Number(result?.affectedRows || 0);

  if (overwrite || affectedRows > 0) {
    // INSERT IGNORE doesn't say which rows were new; marking a season twice is harmless.
    await markPlayerPositionMatchesDirty(validRows.map((row) => Number(row.match_id)));
  }

  if (overwrite) {
    return { inserted: validRows.length, skipped: 0 };
  }

  return {
    inserted: affectedRows,
    skipped: Math.max(0, validRows.length - affectedRows),
  };
}

function matchPayloadWithId(matchObject, matchId) {
  const numericId = Number(matchId);
  if (!Number.isFinite(numericId) || !matchObject || typeof matchObject !== "object") {
    return matchObject;
  }

  if (Number(matchObject?.fixture?.id) === numericId) {
    return matchObject;
  }

  return {
    ...matchObject,
    fixture: {
      ...(matchObject.fixture ?? {}),
      id: numericId,
    },
  };
}

export async function getMatchIdsMissingDetails(ids) {
  const matchIds = normalizeMatchIds(ids);
  const finishedStatuses = [...FINISHED_MATCH_STATUSES];

  if (matchIds.length > 0) {
    const missing = [];

    for (const idChunk of chunkIds(matchIds, MATCH_DETAILS_ID_CHUNK_SIZE)) {
      const [rows] = await pool.query(
        `SELECT m.id AS fixtureId
         FROM matches m
         LEFT JOIN match_details d ON d.match_id = m.id
         WHERE m.id IN (?)
           AND m.status IN (?)
           AND d.match_id IS NULL`,
        [idChunk, finishedStatuses],
      );
      missing.push(...rows.map((row) => Number(row.fixtureId)));
    }

    return missing;
  }

  const [rows] = await pool.query(
    `SELECT m.id AS fixtureId
     FROM matches m
     LEFT JOIN match_details d ON d.match_id = m.id
     WHERE m.status IN (?)
       AND d.match_id IS NULL
     ORDER BY m.match_date ASC`,
    [finishedStatuses],
  );

  return rows.map((row) => Number(row.fixtureId));
}

export async function getFinishedMatchesMissingXg(season = CURRENT_SEASON) {
  await ensureMatchDetailsFotmobColumn();
  const normalizedSeason = normalizeSeasonValue(season) ?? CURRENT_SEASON;
  const finishedStatuses = [...FINISHED_MATCH_STATUSES];

  const [rows] = await pool.query(
    `SELECT m.id AS fixtureId,
            m.league_id,
            m.season,
            m.round,
            m.home_team_id,
            m.away_team_id,
            m.match_date,
            m.status,
            m.home_score,
            m.away_score,
            d.home_xg,
            d.away_xg,
            d.match_id IS NULL AS missing_details
     FROM matches m
     INNER JOIN League l ON l.id = m.league_id
     LEFT JOIN match_details d ON d.match_id = m.id
     WHERE m.season = ?
       AND l.type IN ('league', 'cup')
       AND m.status IN (?)
       AND (d.match_id IS NULL OR (d.home_xg IS NULL AND d.away_xg IS NULL))
       AND (d.fotmob IS NULL OR COALESCE(JSON_TYPE(JSON_EXTRACT(d.fotmob, '$.homeXg')), 'NULL') = 'NULL')
     ORDER BY m.match_date DESC`,
    [normalizedSeason, finishedStatuses],
  );

  return mapMatchXgLookupRows(rows);
}

// retryable (the nightly job): also matches whose FotMob data has no xG yet and were played in the
// last 7 days; skips matches FotMob has already failed on 5 times or that were tried in the last 20h;
// newest first. Without it: every match with no FotMob data at all, oldest first.
export async function getFinishedMatchIdsMissingFotmob({
  season = CURRENT_SEASON,
  domesticLeagueIds,
  europeanLeagueIds,
  retryable = false,
  minSeason = null,
  limit = null,
} = {}) {
  await ensureMatchDetailsFotmobColumn();
  await ensureFotmobSchema();
  // season "all" skips the season filter entirely; minSeason keeps this season and later
  const allSeasons = season === "all" || minSeason != null;
  const normalizedSeason = normalizeSeasonValue(season) ?? CURRENT_SEASON;
  const finishedStatuses = [...FINISHED_MATCH_STATUSES];
  const missingSql = retryable
    ? `(d.fotmob IS NULL
         OR (COALESCE(JSON_TYPE(JSON_EXTRACT(d.fotmob, '$.homeXg')), 'NULL') = 'NULL'
             AND m.match_date >= NOW() - INTERVAL 7 DAY))
       AND COALESCE(a.attempts, 0) < 5
       AND (a.tried_at IS NULL OR a.tried_at < NOW() - INTERVAL 20 HOUR)`
    : "d.fotmob IS NULL";
  const safeLimit = Number.isFinite(Number(limit)) && Number(limit) > 0 ? Math.floor(Number(limit)) : null;
  const [rows] = await pool.query(
    `SELECT m.id AS fixtureId
     FROM matches m
     LEFT JOIN match_details d ON d.match_id = m.id
     LEFT JOIN fotmob_match_attempts a ON a.match_id = m.id
     WHERE (? OR m.season = ?)
       AND m.season >= ?
       AND m.status IN (?)
       AND ${missingSql}
       AND (
         m.league_id IN (?)
         OR (
           m.league_id IN (?)
           AND (
             LOWER(m.round) LIKE '%league stage%'
             OR LOWER(m.round) LIKE '%group stage%'
           )
         )
       )
     ORDER BY m.match_date ${retryable ? "DESC" : "ASC"}
     ${safeLimit ? `LIMIT ${safeLimit}` : ""}`,
    [allSeasons, normalizedSeason, Number(minSeason) || 0, finishedStatuses, domesticLeagueIds, europeanLeagueIds],
  );

  return rows.map((row) => Number(row.fixtureId));
}

function mapMatchXgLookupRows(rows) {
  const teamNameById = new Map((allDBTeams || []).map((team) => [team.ID, team.name]));

  return rows.map((row) => {
    const league = getCatalogLeague(row.league_id);
    return {
      fixtureId: Number(row.fixtureId),
      fixtureDate: row.match_date,
      fixtureStatus: row.status,
      leagueId: Number(row.league_id),
      leagueName: league?.name ?? String(row.league_id),
      leagueSeason: row.season,
      leagueRound: row.round,
      homeTeamId: row.home_team_id,
      homeTeamName: teamNameById.get(row.home_team_id) || "Unknown",
      awayTeamId: row.away_team_id,
      awayTeamName: teamNameById.get(row.away_team_id) || "Unknown",
      homeGoals: row.home_score,
      awayGoals: row.away_score,
      missingDetails: Boolean(row.missing_details),
    };
  });
}

export async function getMatchesForXgLookup(ids) {
  const matchIds = normalizeMatchIds(ids);
  if (matchIds.length === 0) {
    return [];
  }

  const [rows] = await pool.query(
    `SELECT m.id AS fixtureId,
            m.league_id,
            m.season,
            m.round,
            m.home_team_id,
            m.away_team_id,
            m.match_date,
            m.status,
            m.home_score,
            m.away_score,
            d.home_xg,
            d.away_xg,
            d.match_id IS NULL AS missing_details
     FROM matches m
     LEFT JOIN match_details d ON d.match_id = m.id
     WHERE m.id IN (?)`,
    [matchIds],
  );

  const byId = new Map(mapMatchXgLookupRows(rows).map((row) => [row.fixtureId, row]));
  return matchIds.map((id) => byId.get(id)).filter(Boolean);
}

export async function setMatchExpectedGoals(matchId, homeXg, awayXg) {
  const id = Number(matchId);
  if (!Number.isFinite(id) || id <= 0) {
    throw new Error("matchId is required");
  }

  const [matches] = await pool.query(
    `SELECT id FROM matches WHERE id = ? LIMIT 1`,
    [id],
  );
  if (!matches.length) {
    throw new Error(`Match ${id} was not found`);
  }

  await pool.query(
    `INSERT INTO match_details (match_id, home_xg, away_xg)
     VALUES (?, ?, ?)
     ON DUPLICATE KEY UPDATE home_xg = VALUES(home_xg), away_xg = VALUES(away_xg)`,
    [id, homeXg, awayXg],
  );

  return { matchId: id, home: homeXg, away: awayXg, hasXg: homeXg != null || awayXg != null };
}

export async function setMatchFotmob(matchId, fotmob) {
  const id = Number(matchId);
  if (!Number.isFinite(id) || id <= 0) {
    throw new Error("matchId is required");
  }

  await ensureMatchDetailsFotmobColumn();
  const payload = fotmob == null ? null : JSON.stringify(fotmob);
  await pool.query(
    `INSERT INTO match_details (match_id, fotmob)
     VALUES (?, ?)
     ON DUPLICATE KEY UPDATE fotmob = VALUES(fotmob)`,
    [id, payload],
  );

  return { matchId: id, saved: true };
}

export async function getMatchIdsWithoutDetails({ finishedOnly = false, overwrite = false, limit = null } = {}) {
  const params = [];
  let sql = overwrite
    ? `SELECT m.id AS fixtureId FROM matches m`
    : `SELECT m.id AS fixtureId
       FROM matches m
       LEFT JOIN match_details d ON d.match_id = m.id
       WHERE d.match_id IS NULL`;

  if (finishedOnly) {
    sql += overwrite ? ` WHERE m.status IN (?)` : ` AND m.status IN (?)`;
    params.push([...FINISHED_MATCH_STATUSES]);
  }

  sql += ` ORDER BY m.match_date ASC`;

  const parsedLimit = Number(limit);
  if (Number.isFinite(parsedLimit) && parsedLimit > 0) {
    sql += ` LIMIT ?`;
    params.push(parsedLimit);
  }

  const [rows] = await pool.query(sql, params);
  return rows.map((row) => Number(row.fixtureId)).filter((id) => Number.isFinite(id));
}
