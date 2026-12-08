import { CURRENT_SEASON } from "../shared/defaults.js";
import { hasLogo } from "./lib/image-files.js";
import pool from "./config.js";
import { addColumnIfMissing, ensureFotmobSchema } from "./fotmob-data-access.js";
import { allDBTeams, getCatalogLeague } from "./lib/catalog.js";
import { getTeamById, isAgeGroupNationalSide } from "./services/teams-service.js";
import {
  extractPlayerProfile,
  isValidPlayerId,
  mergeProfileValue,
} from "./lib/backend-helper.js";
import {
  MATCH_DETAILS_COLUMNS,
  detailsRowToMatchObject,
  matchObjectToDetailsRow,
  parseJsonColumn,
  serializeFixtureDate,
  unwrapMatchPayload,
} from "./lib/match-details-mapper.js";
import { normalizeLeagueConfig, normalizeSeasonValue } from "./lib/league-season.js";

let leagueSeasonTableConfigPromise = null;
const FINISHED_MATCH_STATUSES = new Set(["FT", "AET", "PEN"]);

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

function dbQuery(conn) {
  return conn ?? pool;
}

async function getLeagueSeasonTableConfig() {
  if (!leagueSeasonTableConfigPromise) {
    leagueSeasonTableConfigPromise = (async () => {
      try {
        const [columns] = await pool.query("SHOW COLUMNS FROM LeagueSeason");
        const fields = columns.map((column) => column.Field);
        const fieldLookup = new Map(fields.map((field) => [field.toLowerCase(), field]));
        const leagueColumn = ["league_id", "league", "leagueid"].find((candidate) => fieldLookup.has(candidate));
        const seasonColumn = ["season", "year"].find((candidate) => fieldLookup.has(candidate));

        if (!leagueColumn || !seasonColumn) {
          console.warn("LeagueSeason table found, but expected league/season columns were not detected.");
          return null;
        }

        return {
          leagueColumn: fieldLookup.get(leagueColumn),
          seasonColumn: fieldLookup.get(seasonColumn),
        };
      } catch (error) {
        console.warn("LeagueSeason table is unavailable, falling back to League.season.", error.message);
        return null;
      }
    })();
  }

  return leagueSeasonTableConfigPromise;
}

export async function loadLeagueSeasonRows() {
  const tableConfig = await getLeagueSeasonTableConfig();
  if (!tableConfig) {
    return [];
  }

  const [rows] = await pool.query(
    `SELECT \`${tableConfig.leagueColumn}\` AS leagueID, \`${tableConfig.seasonColumn}\` AS season FROM LeagueSeason`,
  );

  return rows
    .map((row) => ({
      leagueID: Number(row.leagueID),
      season: normalizeSeasonValue(row.season),
    }))
    .filter((row) => Number.isFinite(row.leagueID) && row.season !== null);
}

function normalizeNationLookupKey(value) {
  const normalized = String(value || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

  return normalized.length > 0 ? normalized : null;
}

function buildNationIdResolver() {
  const nationIdByName = new Map();

  for (const team of allDBTeams || []) {
    const key = normalizeNationLookupKey(team?.name);
    const teamID = Number(team?.ID);

    if (!key || !Number.isFinite(teamID) || nationIdByName.has(key) || isAgeGroupNationalSide(team?.name)) {
      continue;
    }

    nationIdByName.set(key, teamID);
  }

  return (nationName) => {
    const key = normalizeNationLookupKey(nationName);
    if (!key) {
      return null;
    }

    return nationIdByName.get(key) ?? null;
  };
}

function nameTokens(value) {
  return String(value || "")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((token) => token.length > 1);
}

// API-Football sometimes records a move to an unknown club as a "club" named after the
// player ("M. Raphael" -> "Raphael Michel"). Such a club's name uses only the player's name tokens.
export function isPlayerNamePlaceholderTransfer(row) {
  const playerTokens = new Set([
    ...nameTokens(row?.player_first_name),
    ...nameTokens(row?.player_last_name),
    ...nameTokens(row?.player_name),
  ]);
  if (playerTokens.size === 0) return false;

  // Otherwise: a crest-less "club" of 2-3 words that shares a word with the player's name,
  // where every other word starts with the player's first initial ("M. Raphael" -> "Raphael Michel",
  // "Yurij Obert" -> "Obert Yuriy").
  const initial = String(row?.player_name || "").trim().charAt(0).toLowerCase();

  return [
    [row?.team_in_name, row?.team_in_id],
    [row?.team_out_name, row?.team_out_id],
  ].some(([clubName, clubId]) => {
    const clubTokens = nameTokens(clubName);
    if (clubTokens.length >= 2 && clubTokens.every((token) => playerTokens.has(token))) {
      return true;
    }
    if (!initial || clubTokens.length < 2 || clubTokens.length > 3 || hasLogo(clubId)) {
      return false;
    }
    const shared = clubTokens.filter((token) => playerTokens.has(token));
    const others = clubTokens.filter((token) => !playerTokens.has(token));
    return shared.length >= 1 && others.every((token) => token.startsWith(initial));
  });
}

function withoutAgeGroupNation(rows) {
  return rows.map((row) => {
    if (!isAgeGroupNationalSide(row?.player_nation_name)) {
      return row;
    }

    return {
      ...row,
      player_nation: 0,
      player_nation_name: "",
    };
  });
}

export async function loadPlayers() {
  try {
    const [rows] = await pool.query("SELECT * FROM Player");
    return rows;
  } catch (error) {
    console.error("Error loading players from the database:", error);
    throw error;
  }
}

export async function loadPlayerById(playerID) {
  const normalizedID = Number(playerID);
  if (!Number.isFinite(normalizedID) || normalizedID <= 0) {
    return null;
  }

  const [rows] = await pool.query("SELECT * FROM Player WHERE id = ?", [normalizedID]);
  return rows[0] ?? null;
}

export async function loadTeams() {
  try {
    const [rows] = await pool.query("SELECT * FROM Team");
    return rows;
  } catch (error) {
    console.error("Error loading teams from the database:", error);
    throw error;
  }
}

export async function loadLeagues() {
  try {
    const [rows] = await pool.query("SELECT * FROM League");
    const leagueSeasonRows = await loadLeagueSeasonRows();
    const seasonsByLeague = new Map();

    for (const { leagueID, season } of leagueSeasonRows) {
      if (!seasonsByLeague.has(leagueID)) {
        seasonsByLeague.set(leagueID, new Set());
      }

      seasonsByLeague.get(leagueID).add(season);
    }

    let leagues = rows.map((league) => {
      const seasons = [...(seasonsByLeague.get(Number(league.id)) ?? [])]
        .sort((a, b) => b - a);

      return {
        ...league,
        season: seasons[0] ?? league.season,
        seasons: seasons.length > 0 ? seasons : [Number(league.season)],
      };
    });
    leagues = leagues.sort((a, b) => a.sort_order - b.sort_order);
    leagues = leagues.filter((lg) => lg.Visible);
    return leagues;
  } catch (error) {
    console.error("Error loading leagues from the database:", error);
    throw error;
  }
}

export async function saveLeagueStandingsToDb(leagueID, standings, season = CURRENT_SEASON) {
  try {
    await pool.execute(
      "INSERT INTO `League_Standing` (league_id, standings, season) VALUES (?, ?, ?)",
      [leagueID, JSON.stringify(standings), season],
    );

    return { leagueID, standings };
  } catch (error) {
    console.error(`Error saving standings for league ${leagueID}:`, error);
    throw error;
  }
}

export async function getLeagueStandingsFromDb(leagueID, season = null) {
  try {
    const normalizedSeason = normalizeSeasonValue(season);
    const query = normalizedSeason === null
      ? "SELECT standings FROM `League_Standing` WHERE league_id = ? ORDER BY id DESC LIMIT 1"
      : "SELECT standings FROM `League_Standing` WHERE league_id = ? AND season = ? ORDER BY id DESC LIMIT 1";
    const params = normalizedSeason === null
      ? [leagueID]
      : [leagueID, normalizedSeason];
    const [rows] = await pool.query(query, params);

    if (!rows.length) {
      return [];
    }

    const standings = rows[0].standings;

    if (Array.isArray(standings)) {
      return standings;
    }

    if (typeof standings === "string") {
      return JSON.parse(standings);
    }

    return standings || [];
  } catch (error) {
    console.error(
      `Error loading standings for league ${leagueID}${normalizedSeason === null ? "" : ` in season ${normalizedSeason}`}:`,
      error,
    );
    return [];
  }
}

export async function insertPlayersToDb(allPlayers, { overwritePosition = true } = {}) {
  // Filter out players without valid IDs
  const validPlayers = allPlayers.filter((player) => isValidPlayerId(player.id));

  if (validPlayers.length === 0) {
    console.log({ message: "No valid players to insert." });
    return;
  }

  const BATCH_SIZE = 500; // Reduced to 500 (2500 placeholders per batch)
  let totalInserted = 0;

  try {
    // Process in batches
    for (let i = 0; i < validPlayers.length; i += BATCH_SIZE) {
      const batch = validPlayers.slice(i, i + BATCH_SIZE);

      // Prepare bulk insert values for this batch
      const values = batch.map((player) => [
        player.id,
        player.name,
        player.club,
        player.nation,
        player.position[0] || "",
      ]);

      // Create placeholders and flatten values
      const placeholders = batch.map(() => "(?, ?, ?, ?, ?)").join(", ");
      const flatValues = values.flat();

      // An empty incoming position never clears a stored one.
      const positionUpdate = overwritePosition
        ? "position = IF(TRIM(IFNULL(VALUES(position), '')) = '', position, VALUES(position))"
        : "position = IF(position IS NULL OR TRIM(IFNULL(position, '')) = '', VALUES(position), position)";

      await pool.execute(
        `INSERT INTO Player (id, name, club, nation, position)
          VALUES ${placeholders}
          ON DUPLICATE KEY UPDATE
          club = IF(VALUES(club) <> 0 AND club <> VALUES(club), VALUES(club), club),
          nation = IF(VALUES(nation) <> 0 AND nation <> VALUES(nation), VALUES(nation), nation),
          ${positionUpdate};`,
        flatValues,
      );

      totalInserted += batch.length;
      console.log(
        `Processed ${totalInserted}/${validPlayers.length} players...`,
      );
    }

    console.log({
      message: `${validPlayers.length} players loaded successfully!`,
    });
  } catch (error) {
    console.error({ error: "Error loading players.", details: error.message });
  }
}

export async function getTransferPlayersForInsert() {
  try {
    const [rows] = await pool.query(
      `SELECT
         latest.player_id AS id,
         COALESCE(NULLIF(TRIM(latest.player_name), ''), CONCAT('Player ', latest.player_id)) AS name,
         COALESCE(
           NULLIF(latest.team_in_id, 0),
           NULLIF(latest.team_out_id, 0),
           0
         ) AS club,
         latest.transfer_date AS transferDate
       FROM Player_Transfer latest
       INNER JOIN (
         SELECT player_id, id AS max_id
         FROM (
           SELECT player_id, id,
             ROW_NUMBER() OVER (
               PARTITION BY player_id
               ORDER BY transfer_date IS NULL ASC, transfer_date DESC, id DESC
             ) AS rn
           FROM Player_Transfer
         ) ranked
         WHERE rn = 1
       ) grouped ON grouped.max_id = latest.id`,
    );

    return rows.map((row) => ({
      id: Number(row.id),
      name: row.name,
      club: Number(row.club) || 0,
      transferDate: row.transferDate ?? null,
      nation: 0,
      position: [""],
    }));
  } catch (error) {
    if (error?.code === "ER_NO_SUCH_TABLE") {
      console.warn("[getTransferPlayersForInsert] Player_Transfer table does not exist yet.");
      return [];
    }

    console.error("Error loading transfer players for insert:", error);
    throw error;
  }
}

export async function getPlayersMissingExtraData() {
  try {
    const [rows] = await pool.query(
      `SELECT id, name
       FROM Player
       WHERE (first_name IS NULL OR TRIM(first_name) = '')
         AND (last_name IS NULL OR TRIM(last_name) = '')
         AND birth_date IS NULL
         AND (birth_location IS NULL OR TRIM(birth_location) = '')
         AND (height IS NULL OR height = 0)
         AND (weight IS NULL OR weight = 0)
         AND (shirt_number IS NULL OR shirt_number = 0)
       ORDER BY name ASC, id ASC`,
    );

    return rows.map((row) => ({
      id: Number(row.id),
      name: row.name,
    }));
  } catch (error) {
    console.error("Error loading players missing extra data:", error);
    throw error;
  }
}

export async function updatePlayerProfilesInDb(playerPayloads = []) {
  console.log(
    `[updatePlayerProfilesInDb] Starting profile update from ${playerPayloads.length} raw player payload(s).`,
  );

  const profilesById = new Map();
  const resolveNationId = buildNationIdResolver();
  let skippedPayloads = 0;
  let unresolvedNationPayloads = 0;

  for (const payload of playerPayloads) {
    const profile = extractPlayerProfile(payload, { resolveNationId });
    if (!profile) {
      skippedPayloads += 1;
      continue;
    }

    const nationality = String(payload?.player?.nationality || payload?.nationality || "").trim();
    if (nationality && profile.nation === null) {
      unresolvedNationPayloads += 1;
    }

    const existing = profilesById.get(profile.id);
    if (!existing) {
      profilesById.set(profile.id, profile);
      continue;
    }

    profilesById.set(profile.id, {
      id: profile.id,
      firstName: mergeProfileValue(existing.firstName, profile.firstName),
      lastName: mergeProfileValue(existing.lastName, profile.lastName),
      birthDate: mergeProfileValue(existing.birthDate, profile.birthDate),
      birthLocation: mergeProfileValue(existing.birthLocation, profile.birthLocation),
      height: mergeProfileValue(existing.height, profile.height),
      weight: mergeProfileValue(existing.weight, profile.weight),
      nation: mergeProfileValue(existing.nation, profile.nation),
      shirtNumber: mergeProfileValue(existing.shirtNumber, profile.shirtNumber),
    });
  }

  const profiles = [...profilesById.values()];
  console.log(
    `[updatePlayerProfilesInDb] Collapsed to ${profiles.length} unique player profile(s). Skipped ${skippedPayloads} payload(s) without a valid player id.`,
  );

  if (unresolvedNationPayloads > 0) {
    console.warn(
      `[updatePlayerProfilesInDb] Could not map nationality name to nation ID for ${unresolvedNationPayloads} payload(s). Existing DB nation values were preserved for those players.`,
    );
  }

  if (profiles.length === 0) {
    console.warn("[updatePlayerProfilesInDb] No valid player profiles found to update.");
    return {
      processed: 0,
      updatedRows: 0,
    };
  }

  let updatedRows = 0;
  const LOG_INTERVAL = 250;

  for (let i = 0; i < profiles.length; i += 1) {
    const profile = profiles[i];

    try {
      const [result] = await pool.execute(
        `UPDATE Player
         SET
           first_name = COALESCE(?, first_name),
           last_name = COALESCE(?, last_name),
           birth_date = COALESCE(?, birth_date),
           birth_location = COALESCE(?, birth_location),
           height = COALESCE(?, height),
           weight = COALESCE(?, weight),
           nation = COALESCE(?, nation),
           shirt_number = COALESCE(?, shirt_number)
         WHERE id = ?`,
        [
          profile.firstName,
          profile.lastName,
          profile.birthDate,
          profile.birthLocation,
          profile.height,
          profile.weight,
          profile.nation,
          profile.shirtNumber,
          profile.id,
        ],
      );

      updatedRows += Number(result?.affectedRows || 0);
    } catch (error) {
      console.error(
        `[updatePlayerProfilesInDb] Failed updating player ${profile.id}:`,
        {
          profile,
          error: error.message,
        },
      );
      throw error;
    }

    const processed = i + 1;
    if (processed % LOG_INTERVAL === 0 || processed === profiles.length) {
      console.log(
        `[updatePlayerProfilesInDb] Processed ${processed}/${profiles.length} profile(s). Rows affected so far: ${updatedRows}`,
      );
    }
  }

  console.log(
    `[updatePlayerProfilesInDb] Completed profile update. Processed ${profiles.length} unique player(s), rows affected: ${updatedRows}`,
  );

  return {
    processed: profiles.length,
    updatedRows,
  };
}

export async function insertTeamsToDb(teams) {
  try {
    for (const team of teams) {
      const { ID, name } = team;
      // The column defaults to 0 (national team), so new rows must set it explicitly.
      const isClub = team.is_club === 0 || team.is_club === false ? 0 : 1;
      await pool.execute(
        `INSERT INTO Team (ID, name, is_club)
          VALUES (?, ?, ?)
          ON DUPLICATE KEY UPDATE
          name = VALUES(name);`,
        [ID, name, isClub],
      );
    }
    console.log({ message: "Teams loaded successfully!" });
  } catch (error) {
    console.error({ error: "Error loading teams.", details: error.message });
  }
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

// ISO fixture date ("2026-10-11T08:00:00+00:00") to a DATETIME literal.
function toDbDateTime(date) {
  return String(date ?? "").replace("T", " ").slice(0, 19);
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

function chunkIds(ids, size) {
  const chunks = [];
  for (let i = 0; i < ids.length; i += size) {
    chunks.push(ids.slice(i, i + size));
  }
  return chunks;
}

function normalizeMatchIds(ids) {
  const source = ids === undefined || ids === null ? [] : Array.isArray(ids) ? ids : [ids];
  return [...new Set(source.map((id) => Number(id)).filter((id) => Number.isFinite(id)))];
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

function parseStoredSquad(rawSquad) {
  if (rawSquad == null) {
    return null;
  }

  if (typeof rawSquad === "string") {
    try {
      return JSON.parse(rawSquad);
    } catch (error) {
      console.error("Failed to parse stored squad JSON:", error);
      return null;
    }
  }

  return rawSquad;
}

function squadHasPlayers(squad) {
  const candidates = Array.isArray(squad) ? squad : [squad];
  return candidates.some((entry) => Array.isArray(entry?.players) && entry.players.length > 0);
}

function normalizeSquadRecord(rawSquad) {
  const parsed = parseStoredSquad(rawSquad);
  if (!parsed) {
    return null;
  }

  const candidates = Array.isArray(parsed) ? parsed : [parsed];
  const squadWithPlayers = candidates.find((entry) => Array.isArray(entry?.players) && entry.players.length > 0);

  return squadWithPlayers || null;
}

export async function markTeamSquadUpdated(teamID) {
  const normalizedTeamID = Number(teamID);
  if (!Number.isFinite(normalizedTeamID)) {
    return;
  }

  await pool.execute("UPDATE Team SET squad_updated = NOW() WHERE ID = ?", [normalizedTeamID]);
}

export async function saveSquadToDb(teamID, squad) {
  const normalizedTeamID = Number(teamID);
  if (!Number.isFinite(normalizedTeamID)) {
    throw new Error("Invalid team ID provided for squad save.");
  }

  if (!squad || typeof squad !== "object") {
    throw new Error("Invalid squad payload provided for squad save.");
  }

  if (!squadHasPlayers(squad)) {
    throw new Error("Refusing to save empty squad payload.");
  }

  const serializedSquad = JSON.stringify(squad);

  await pool.execute("DELETE FROM Squads WHERE team_id = ?", [normalizedTeamID]);
  await pool.execute(
    "INSERT INTO Squads (team_id, squad) VALUES (?, ?)",
    [normalizedTeamID, serializedSquad],
  );
  await markTeamSquadUpdated(normalizedTeamID);

  return {
    teamID: normalizedTeamID,
    saved: true,
  };
}

export async function getSquadFromDb(teamID) {
  const normalizedTeamID = Number(teamID);
  if (!Number.isFinite(normalizedTeamID)) {
    throw new Error("Invalid team ID provided for squad lookup.");
  }

  const [rows] = await pool.query(
    `SELECT s.squad, t.squad_updated, t.transfer_updated
     FROM Team t
     LEFT JOIN Squads s ON s.team_id = t.ID
     WHERE t.ID = ?
     ORDER BY s.id DESC
     LIMIT 1`,
    [normalizedTeamID],
  );

  if (!rows.length) {
    return { squad: null, squadUpdatedAt: null, transferUpdatedAt: null };
  }

  return {
    squad: normalizeSquadRecord(rows[0].squad),
    squadUpdatedAt: rows[0].squad_updated ?? null,
    transferUpdatedAt: rows[0].transfer_updated ?? null,
  };
}

export async function getTeamsDueForSquadUpdate(limit = 150) {
  const normalizedLimit = Number(limit);
  const safeLimit = Number.isFinite(normalizedLimit) && normalizedLimit > 0
    ? Math.floor(normalizedLimit)
    : 150;

  try {
    const [rows] = await pool.query(
      `SELECT ID, name FROM Team m
       ORDER BY (m.squad_updated IS NOT NULL), m.squad_updated ASC
       LIMIT ${safeLimit}`,
    );

    return rows;
  } catch (error) {
    console.error("Error loading teams due for a squad update:", error);
    return [];
  }
}

// The API sometimes re-reports the same move with the date shifted by a day or two and a
// different type ("-" vs "FS"). Rows for the same player + clubs within this window are one transfer.
const TRANSFER_DUPLICATE_WINDOW_DAYS = 7;

function hasRealTransferType(type) {
  const value = String(type ?? "").trim();
  return value !== "" && !/^[-–—]+$/.test(value) && value.toUpperCase() !== "N/A";
}

// How much a transfer `type` tells us: 2 = has a fee amount ("€ 5M", possibly imported from
// Transfermarkt), 1 = a real label ("Loan", "Free"), 0 = placeholder ("N/A", "-", empty).
// A save never replaces a type with a lower-ranked one, and never replaces a stored amount at all:
// fees come from Transfermarkt (backend/scripts/import-transfermarkt-fees.js), which is more
// reliable than API-Football's, so the API only fills in fees we don't have yet.
function transferTypeRank(type) {
  if (/[0-9]/.test(String(type ?? ""))) return 2;
  return hasRealTransferType(type) ? 1 : 0;
}

// The same rule in SQL for the upsert: `stored` keeps its value unless `incoming` ranks higher or equal.
// ({0,1} instead of ? because mysql2 treats ? as a placeholder.)
const SQL_PLACEHOLDER_TYPE = (column) => `(COALESCE(TRIM(${column}), '') REGEXP '^(-+|–+|—+|N/A){0,1}$')`;
const SQL_KEEP_BETTER_TYPE = `CASE
  WHEN type REGEXP '[0-9]' THEN type
  WHEN ${SQL_PLACEHOLDER_TYPE("VALUES(type)")} AND NOT ${SQL_PLACEHOLDER_TYPE("type")} THEN type
  ELSE VALUES(type)
END`;

// Rows not from API-Football (e.g. 'fotmob', added by backend/services/fotmob-transfers-service.js)
// survive a full player refetch; once API-Football reports the same move the row becomes 'api'.
let transferSourceColumnPromise = null;
export function ensureTransferSourceColumn() {
  if (!transferSourceColumnPromise) {
    transferSourceColumnPromise = addColumnIfMissing("Player_Transfer", "source", "VARCHAR(16) NOT NULL DEFAULT 'api'")
      .catch((error) => {
        transferSourceColumnPromise = null;
        throw error;
      });
  }
  return transferSourceColumnPromise;
}

// Returns the closest existing row for the same player + clubs inside the duplicate window
// (or the undated row when the incoming transfer has no date), with its day distance.
async function findNearDuplicateTransfer(connection, playerID, transferDate, teamInID, teamOutID) {
  const [rows] = transferDate
    ? await connection.query(
      `SELECT id, type, ABS(DATEDIFF(transfer_date, ?)) AS day_diff
       FROM Player_Transfer
       WHERE player_id = ? AND team_in_id <=> ? AND team_out_id <=> ?
         AND transfer_date IS NOT NULL
         AND ABS(DATEDIFF(transfer_date, ?)) <= ?
       ORDER BY day_diff ASC, id DESC
       LIMIT 1`,
      [transferDate, playerID, teamInID, teamOutID, transferDate, TRANSFER_DUPLICATE_WINDOW_DAYS],
    )
    : await connection.query(
      `SELECT id, type, NULL AS day_diff
       FROM Player_Transfer
       WHERE player_id = ? AND team_in_id <=> ? AND team_out_id <=> ? AND transfer_date IS NULL
       ORDER BY id DESC
       LIMIT 1`,
      [playerID, teamInID, teamOutID],
    );
  return rows[0] ?? null;
}

export async function saveTransfersToDb(transfersData, { replacePlayerHistory = false } = {}) {
  const players = Array.isArray(transfersData) ? transfersData : [];

  if (players.length === 0) {
    return { saved: 0 };
  }

  await pool.query(`
    CREATE TABLE IF NOT EXISTS Player_Transfer (
      id INT AUTO_INCREMENT PRIMARY KEY,
      player_id INT NOT NULL,
      player_name VARCHAR(255) NOT NULL,
      transfer_date DATE NULL,
      type VARCHAR(50) NULL,
      team_in_id INT NULL,
      team_in_name VARCHAR(255) NULL,
      team_out_id INT NULL,
      team_out_name VARCHAR(255) NULL,
      api_updated_at DATETIME NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      UNIQUE KEY uniq_transfer (player_id, transfer_date, team_in_id, team_out_id),
      INDEX idx_player (player_id),
      INDEX idx_team_in (team_in_id),
      INDEX idx_team_out (team_out_id)
    )
  `);
  await ensureTransferSourceColumn();

  const playersByID = new Map();
  for (const playerEntry of players) {
    const playerID = Number(playerEntry?.player?.id);
    if (!isValidPlayerId(playerID)) {
      continue;
    }

    playersByID.set(playerID, playerEntry);
  }

  if (playersByID.size === 0) {
    return { saved: 0 };
  }

  // The API occasionally returns players without a name; fall back to the stored name.
  const idsMissingName = [...playersByID.entries()]
    .filter(([, entry]) => !entry?.player?.name)
    .map(([playerID]) => playerID);
  const fallbackNames = new Map();

  if (idsMissingName.length > 0) {
    const [rows] = await pool.query(
      `SELECT id, name FROM Player WHERE id IN (${idsMissingName.map(() => "?").join(", ")})`,
      idsMissingName,
    );

    for (const row of rows) {
      if (row?.name) {
        fallbackNames.set(Number(row.id), row.name);
      }
    }
  }

  const connection = await pool.getConnection();
  let savedCount = 0;

  try {
    await connection.beginTransaction();

    for (const [playerID, playerEntry] of playersByID) {
      const playerName = playerEntry?.player?.name || fallbackNames.get(playerID) || null;
      if (!playerName) {
        console.warn(`Skipping transfers for player ${playerID}: missing player name.`);
        continue;
      }
      const apiUpdatedAt = playerEntry?.update
        ? new Date(playerEntry.update)
        : null;
      const transfers = Array.isArray(playerEntry.transfers) ? playerEntry.transfers : [];
      const transferKeys = new Set();

      // Team-level API payloads only include transfers involving that club, not the
      // player's full history. Replacing all rows would wipe career moves gathered
      // from other clubs. Only wipe when we have a complete player-level payload.
      // Fees we already know for this player (e.g. imported from Transfermarkt). A full rewrite
      // re-applies them to the matching re-inserted move, even when the API sends a different amount.
      let knownFees = [];
      if (replacePlayerHistory) {
        [knownFees] = await connection.query(
          `SELECT team_in_id, team_out_id, DATE_FORMAT(transfer_date, '%Y-%m-%d') AS transfer_date, type
           FROM Player_Transfer
           WHERE player_id = ? AND type REGEXP '[0-9]'`,
          [playerID],
        );
        await connection.execute("DELETE FROM Player_Transfer WHERE player_id = ? AND source = 'api'", [playerID]);
      }
      const knownFeeFor = (transferDate, teamInID, teamOutID) => knownFees.find((known) => (
        Number(known.team_in_id ?? -1) === Number(teamInID ?? -1)
        && Number(known.team_out_id ?? -1) === Number(teamOutID ?? -1)
        && (known.transfer_date === null || transferDate === null
          ? known.transfer_date === transferDate
          : Math.abs(Date.parse(known.transfer_date) - Date.parse(transferDate))
            <= TRANSFER_DUPLICATE_WINDOW_DAYS * 24 * 60 * 60 * 1000)
      ))?.type ?? null;

      for (const transfer of transfers) {
        const transferDate = transfer?.date || null;
        const teamInID = transfer?.teams?.in?.id ?? null;
        const teamOutID = transfer?.teams?.out?.id ?? null;
        const transferKey = JSON.stringify([transferDate, teamInID, teamOutID]);
        if (transferKeys.has(transferKey)) {
          continue;
        }
        transferKeys.add(transferKey);

        const apiType = transfer?.type ?? null;
        const type = knownFeeFor(transferDate, teamInID, teamOutID) ?? apiType;
        const teamInName = transfer?.teams?.in?.name ?? null;
        const teamOutName = transfer?.teams?.out?.name ?? null;

        // Guardrail: if this move is already stored under a nearby date (or with no date), update that
        // row instead of inserting a near-duplicate. Exact-date matches fall through to the upsert below.
        const existing = await findNearDuplicateTransfer(connection, playerID, transferDate, teamInID, teamOutID);
        if (existing && (transferDate === null || Number(existing.day_diff) > 0)) {
          // Only take the incoming date/type when it says more than the stored one (see transferTypeRank).
          const adoptIncoming = transferTypeRank(type) > transferTypeRank(existing.type);
          const [result] = await connection.execute(
            `UPDATE Player_Transfer
             SET player_name = ?,
                 team_in_name = COALESCE(?, team_in_name),
                 team_out_name = COALESCE(?, team_out_name),
                 api_updated_at = COALESCE(?, api_updated_at),
                 source = 'api'
                 ${adoptIncoming ? ", type = ?, transfer_date = COALESCE(?, transfer_date)" : ""}
             WHERE id = ?`,
            adoptIncoming
              ? [playerName, teamInName, teamOutName, apiUpdatedAt, type, transferDate, existing.id]
              : [playerName, teamInName, teamOutName, apiUpdatedAt, existing.id],
          );
          savedCount += result.affectedRows;
          continue;
        }

        // On an exact-date duplicate, a stored fee amount is kept whatever the API sends, and a real
        // label is not replaced by a placeholder. Also used on a full refetch: rows that are not
        // 'api' survive its DELETE and the same move must then update them, not collide.
        const insertSql = `INSERT INTO Player_Transfer
          (player_id, player_name, transfer_date, type, team_in_id, team_in_name, team_out_id, team_out_name, api_updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON DUPLICATE KEY UPDATE
            player_name = VALUES(player_name),
            type = ${SQL_KEEP_BETTER_TYPE},
            team_in_name = VALUES(team_in_name),
            team_out_name = VALUES(team_out_name),
            api_updated_at = VALUES(api_updated_at),
            source = 'api';`;

        const [result] = await connection.execute(
          insertSql,
          [playerID, playerName, transferDate, type, teamInID, teamInName, teamOutID, teamOutName, apiUpdatedAt],
        );
        savedCount += result.affectedRows;
      }
    }

    await connection.commit();
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }

  return { saved: savedCount };
}

// Team-to-league membership only exists per-fixture in `matches`. Resolve it to a team ID list first
// (filtered by the indexed league_id) instead of correlating against the ~80k-row matches table per
// transfer row, which was a full cross-scan against Player_Transfer's ~240k rows and hung indefinitely.
// Returns null when no league filter applies, or { sql, params, empty } otherwise.
async function buildTransferLeagueFilter(leagueIDs) {
  const leagues = (Array.isArray(leagueIDs) ? leagueIDs : [leagueIDs])
    .map(Number)
    .filter(Number.isFinite);

  if (!leagues.length) {
    return null;
  }

  const placeholders = leagues.map(() => "?").join(",");
  const [teamRows] = await pool.query(
    `SELECT DISTINCT home_team_id AS team_id FROM matches WHERE league_id IN (${placeholders})
     UNION
     SELECT DISTINCT away_team_id AS team_id FROM matches WHERE league_id IN (${placeholders})`,
    [...leagues, ...leagues],
  );
  const teamIDs = teamRows.map((row) => Number(row.team_id)).filter(Number.isFinite);

  if (teamIDs.length === 0) {
    return { sql: "", params: [], empty: true };
  }

  const teamPlaceholders = teamIDs.map(() => "?").join(",");
  return {
    sql: `(pt.team_in_id IN (${teamPlaceholders}) OR pt.team_out_id IN (${teamPlaceholders}))`,
    params: [...teamIDs, ...teamIDs],
    empty: false,
  };
}

const TRANSFER_LIST_COLUMNS = `
  pt.player_id,
  pt.player_name,
  pt.transfer_date,
  pt.type,
  pt.team_in_id,
  pt.team_in_name,
  pt.team_out_id,
  pt.team_out_name,
  p.nation AS player_nation,
  nation.name AS player_nation_name,
  p.position AS player_position,
  p.first_name AS player_first_name,
  p.last_name AS player_last_name`;

// Fee in € millions parsed from the API's free-text type ("€ 1.5M", "500K €", "2M"); NULL for
// Free / Loan / N/A and anything else without a number. No literal "?" in here: this is spliced
// into queries with placeholders, where mysql2 would take it for one (hence {0,1}).
// The inner CAST to CHAR matters: MySQL 8.0 drops the decimals when REGEXP_SUBSTR's
// result is cast straight to DECIMAL ("€ 50.7M" came out as 50).
const TRANSFER_FEE_SQL = `(CASE WHEN pt.type REGEXP '[0-9]'
  THEN CAST(CAST(REGEXP_SUBSTR(pt.type, '[0-9]+([.][0-9]+){0,1}') AS CHAR) AS DECIMAL(14,3))
    * (CASE WHEN pt.type REGEXP '[0-9] {0,1}[Mm]' THEN 1 WHEN pt.type REGEXP '[0-9] {0,1}[Kk]' THEN 0.001 ELSE 0.000001 END)
  END)`;

// SQL for each column of the /transfers table (shared/table-specs.js TRANSFER_COLUMNS).
// The text columns use an accent-insensitive collation (utf8mb4_0900_ai_ci), so
// LIKE '%muller%' finds "Müller", as the browser tables do.
const TRANSFER_COLUMN_SQL = {
  player: "pt.player_name",
  from: "pt.team_out_name",
  to: "pt.team_in_name",
  date: "pt.transfer_date",
  fee: TRANSFER_FEE_SQL,
};

function escapeLike(value) {
  return String(value).replace(/[\\%_]/g, (char) => `\\${char}`);
}

// One normalized table filter (shared/table/filters.js) as SQL conditions.
function transferFilterConditions(key, filter) {
  const sql = TRANSFER_COLUMN_SQL[key];
  if (!sql || !filter) {
    return [];
  }

  if ("q" in filter) {
    const pattern = `%${escapeLike(String(filter.q).slice(0, 60))}%`;
    return filter.op === "excludes"
      ? [{ sql: `COALESCE(${sql}, '') NOT LIKE ?`, params: [pattern] }]
      : [{ sql: `${sql} LIKE ?`, params: [pattern] }];
  }

  const conditions = [];
  if ("min" in filter || "max" in filter) {
    if (filter.min !== null) conditions.push({ sql: `${sql} >= ?`, params: [filter.min] });
    if (filter.max !== null) conditions.push({ sql: `${sql} <= ?`, params: [filter.max] });
  }
  if ("from" in filter || "to" in filter) {
    if (filter.from) conditions.push({ sql: `${sql} >= ?`, params: [filter.from] });
    // "to" includes the whole day.
    if (filter.to) conditions.push({ sql: `${sql} < DATE_ADD(?, INTERVAL 1 DAY)`, params: [filter.to] });
  }
  return conditions;
}

function transferOrderBy(sorts) {
  const order = (sorts || [])
    .filter((sort) => TRANSFER_COLUMN_SQL[sort.key])
    // Rows without a value go last either way.
    .map(({ key, dir }) => `${TRANSFER_COLUMN_SQL[key]} IS NULL, ${TRANSFER_COLUMN_SQL[key]} ${dir === "asc" ? "ASC" : "DESC"}`);
  // Ties (and "no sort") fall back to newest first.
  return [...order, "pt.transfer_date DESC", "pt.id DESC"].join(", ");
}

// Paginated transfer list for the /transfers page.
// tableState: { sorts, filters } as decoded by shared/table/state.js readState() with
// the TRANSFER_COLUMNS spec, so only known columns and valid filters arrive here.
export async function getTransfersPage({
  page = 1,
  pageSize = 50,
  leagueIDs = [],
  tableState = { sorts: [{ key: "date", dir: "desc" }], filters: {} },
} = {}) {
  const safePageSize = Math.min(Math.max(Math.floor(Number(pageSize)) || 50, 1), 200);
  const requestedPage = Math.max(Math.floor(Number(page)) || 1, 1);
  const emptyResult = { rows: [], total: 0, allTotal: 0, page: 1, totalPages: 1, pageSize: safePageSize };

  const leagueFilter = await buildTransferLeagueFilter(leagueIDs);
  if (leagueFilter?.empty) {
    return emptyResult;
  }

  const conditions = [];
  const params = [];

  if (leagueFilter) {
    conditions.push(leagueFilter.sql);
    params.push(...leagueFilter.params);
  }

  const baseConditions = conditions.length;
  const baseParams = params.length;
  for (const [key, filter] of Object.entries(tableState?.filters || {})) {
    for (const condition of transferFilterConditions(key, filter)) {
      conditions.push(condition.sql);
      params.push(...condition.params);
    }
  }

  const whereFor = (list) => (list.length ? `WHERE ${list.join(" AND ")}` : "");
  const whereSql = whereFor(conditions);

  try {
    const [[countRow]] = await pool.query(
      `SELECT COUNT(*) AS total FROM Player_Transfer pt ${whereSql}`,
      params,
    );
    const total = Number(countRow?.total) || 0;
    // With filters on, also count everything they could match ("Showing 12 of 3,400").
    let allTotal = total;
    if (conditions.length > baseConditions) {
      const [[allRow]] = await pool.query(
        `SELECT COUNT(*) AS total FROM Player_Transfer pt ${whereFor(conditions.slice(0, baseConditions))}`,
        params.slice(0, baseParams),
      );
      allTotal = Number(allRow?.total) || 0;
    }
    const totalPages = Math.max(Math.ceil(total / safePageSize), 1);
    const currentPage = Math.min(requestedPage, totalPages);

    const [rows] = await pool.query(
      `SELECT ${TRANSFER_LIST_COLUMNS}
       FROM Player_Transfer pt
       LEFT JOIN Player p ON p.id = pt.player_id
       LEFT JOIN Team nation ON nation.ID = p.nation
       ${whereSql}
       ORDER BY ${transferOrderBy(tableState?.sorts)}
       LIMIT ? OFFSET ?`,
      [...params, safePageSize, (currentPage - 1) * safePageSize],
    );

    // Rows whose "club" is just the player's own name are API placeholders; a page may show a
    // row or two fewer than pageSize because of this, which keeps paging offsets stable.
    return {
      rows: withoutAgeGroupNation(rows.filter((row) => !isPlayerNamePlaceholderTransfer(row))),
      total,
      allTotal,
      page: currentPage,
      totalPages,
      pageSize: safePageSize,
    };
  } catch (error) {
    console.error("Error loading transfers page:", error);
    return emptyResult;
  }
}

export async function getLatestTransfers(limit = 10, leagueIDs = []) {
  const normalizedLimit = Number(limit);
  const safeLimit = Number.isFinite(normalizedLimit) && normalizedLimit > 0
    ? Math.floor(normalizedLimit)
    : 10;

  const leagueFilter = await buildTransferLeagueFilter(leagueIDs);
  if (leagueFilter?.empty) {
    return [];
  }
  const teamFilter = leagueFilter ? `AND ${leagueFilter.sql}` : "";
  const teamParams = leagueFilter?.params ?? [];

  try {
    const [rows] = await pool.query(
      `SELECT ${TRANSFER_LIST_COLUMNS}
       FROM Player_Transfer pt
       LEFT JOIN Player p ON p.id = pt.player_id
       LEFT JOIN Team nation ON nation.ID = p.nation
       WHERE 1=1 ${teamFilter}
       ORDER BY pt.transfer_date DESC, pt.id DESC
       LIMIT ${safeLimit * 2}`,
      teamParams,
    );

    // Over-fetch, then drop rows whose "club" is just the player's own name (an API placeholder).
    return withoutAgeGroupNation(rows.filter((row) => !isPlayerNamePlaceholderTransfer(row))).slice(0, safeLimit);
  } catch (error) {
    console.error("Error loading latest transfers:", error);
    return [];
  }
}

export async function getTransfersByPlayer(playerID) {
  const normalizedPlayerID = Number(playerID);
  if (!Number.isFinite(normalizedPlayerID)) {
    return [];
  }

  try {
    const [rows] = await pool.query(
      `SELECT
         pt.player_id,
         pt.player_name,
         pt.transfer_date,
         pt.type,
         pt.team_in_id,
         pt.team_in_name,
         pt.team_out_id,
         pt.team_out_name,
         p.nation AS player_nation,
         nation.name AS player_nation_name,
         p.position AS player_position
       FROM Player_Transfer pt
       LEFT JOIN Player p ON p.id = pt.player_id
       LEFT JOIN Team nation ON nation.ID = p.nation
       WHERE pt.player_id = ?
       ORDER BY pt.transfer_date DESC, pt.id DESC`,
      [normalizedPlayerID],
    );

    return withoutAgeGroupNation(rows);
  } catch (error) {
    if (error?.code === "ER_NO_SUCH_TABLE") {
      return [];
    }

    console.error(`Error loading transfers for player ${normalizedPlayerID}:`, error);
    return [];
  }
}

export async function getTransfersByTeam(teamID, limit = 25) {
  const normalizedTeamID = Number(teamID);
  const normalizedLimit = Number(limit);
  const safeLimit = Number.isFinite(normalizedLimit) && normalizedLimit > 0
    ? Math.floor(normalizedLimit)
    : 25;

  if (!Number.isFinite(normalizedTeamID)) {
    return [];
  }

  try {
    const [rows] = await pool.query(
      `SELECT
         pt.player_id,
         pt.player_name,
         pt.transfer_date,
         pt.type,
         pt.team_in_id,
         pt.team_in_name,
         pt.team_out_id,
         pt.team_out_name,
         p.nation AS player_nation,
         nation.name AS player_nation_name,
         p.position AS player_position
       FROM Player_Transfer pt
       LEFT JOIN Player p ON p.id = pt.player_id
       LEFT JOIN Team nation ON nation.ID = p.nation
       WHERE pt.team_in_id = ? OR pt.team_out_id = ?
       ORDER BY pt.transfer_date DESC, pt.id DESC
       LIMIT ${safeLimit}`,
      [normalizedTeamID, normalizedTeamID],
    );

    return withoutAgeGroupNation(rows);
  } catch (error) {
    if (error?.code === "ER_NO_SUCH_TABLE") {
      return [];
    }

    console.error(`Error loading transfers for team ${normalizedTeamID}:`, error);
    return [];
  }
}

export async function getTeamsDueForTransferUpdate(limit = 150) {
  const normalizedLimit = Number(limit);
  const safeLimit = Number.isFinite(normalizedLimit) && normalizedLimit > 0
    ? Math.floor(normalizedLimit)
    : 150;

  try {
    const [rows] = await pool.query(
      `SELECT ID, name FROM Team m 
       WHERE is_club = 1
       ORDER BY (m.transfer_updated IS NOT NULL), m.transfer_updated ASC
       LIMIT ${safeLimit}`,
    );

    return rows;
  } catch (error) {
    console.error("Error loading clubs due for a transfer update:", error);
    return [];
  }
}

export async function markTeamTransfersUpdated(teamID) {
  const normalizedTeamID = Number(teamID);
  if (!Number.isFinite(normalizedTeamID)) {
    return;
  }

  await pool.execute("UPDATE Team SET transfer_updated = NOW() WHERE ID = ?", [normalizedTeamID]);
}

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

function chunkRows(items, size) {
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

let playerPositionTablesPromise = null;

const PLAYER_POSITION_TABLE_SQL = `
  CREATE TABLE IF NOT EXISTS player_position (
    player_id INT NOT NULL,
    season SMALLINT NOT NULL,
    played_season SMALLINT NOT NULL,
    scope ENUM('club', 'nt') NOT NULL,
    role VARCHAR(4) NOT NULL,
    starts SMALLINT UNSIGNED NOT NULL,
    first_start DATE NULL,
    last_start DATE NULL,
    PRIMARY KEY (player_id, season, played_season, scope, role),
    INDEX idx_player_position_role_played (role, played_season)
  )
`;

export async function ensurePlayerPositionTables() {
  if (!playerPositionTablesPromise) {
    playerPositionTablesPromise = (async () => {
      try {
        await pool.query(`
        CREATE TABLE IF NOT EXISTS player_position_dirty (
          season SMALLINT NOT NULL PRIMARY KEY,
          marked_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)
        )
      `);
        await pool.query(PLAYER_POSITION_TABLE_SQL);
        await recreateOutdatedPlayerPositionTable();
      } catch (error) {
        playerPositionTablesPromise = null;
        throw error;
      }
    })();
  }

  return playerPositionTablesPromise;
}

// player_position only holds counts derived from lineups, so a table from an earlier
// layout (no played_season) is dropped, recreated, and every season rebuilt.
async function recreateOutdatedPlayerPositionTable() {
  const [columns] = await pool.query("SHOW COLUMNS FROM player_position LIKE 'played_season'");
  if (columns.length > 0) {
    return;
  }

  await pool.query("DROP TABLE player_position");
  await pool.query(PLAYER_POSITION_TABLE_SQL);
  try {
    await pool.query(
      `INSERT INTO player_position_dirty (season, marked_at)
       SELECT DISTINCT season, NOW(3) FROM matches WHERE status IN (?)
       ON DUPLICATE KEY UPDATE marked_at = NOW(3)`,
      [[...FINISHED_MATCH_STATUSES]],
    );
  } catch (error) {
    // No matches table yet: nothing to rebuild, and an empty table is filled at startup anyway.
    if (error?.code !== "ER_NO_SUCH_TABLE") throw error;
  }
}

// Marking never fails the save that triggered it; a missed mark is caught by the next one.
async function markPlayerPositionsQuietly(task) {
  try {
    await ensurePlayerPositionTables();
    await task();
  } catch (error) {
    console.error("Failed to mark player positions for rebuild:", error);
  }
}

export async function markPlayerPositionSeasonsDirty(seasons) {
  const seasonList = [...new Set((seasons || []).map(Number).filter(Number.isFinite))];
  if (seasonList.length === 0) {
    return;
  }

  await markPlayerPositionsQuietly(() => pool.query(
    `INSERT INTO player_position_dirty (season, marked_at)
     VALUES ${seasonList.map(() => "(?, NOW(3))").join(", ")}
     ON DUPLICATE KEY UPDATE marked_at = NOW(3)`,
    seasonList,
  ));
}

// Seasons of the finished matches among matchIds.
export async function markPlayerPositionMatchesDirty(matchIds) {
  const ids = [...new Set((matchIds || []).map(Number).filter(Number.isFinite))];
  if (ids.length === 0) {
    return;
  }

  await markPlayerPositionsQuietly(() => pool.query(
    `INSERT INTO player_position_dirty (season, marked_at)
     SELECT DISTINCT season, NOW(3) FROM matches WHERE id IN (?) AND status IN (?)
     ON DUPLICATE KEY UPDATE marked_at = NOW(3)`,
    [ids, [...FINISHED_MATCH_STATUSES]],
  ));
}

export async function markAllPlayerPositionSeasonsDirty() {
  await ensurePlayerPositionTables();
  await pool.query(
    `INSERT INTO player_position_dirty (season, marked_at)
     SELECT DISTINCT season, NOW(3) FROM matches WHERE status IN (?)
     ON DUPLICATE KEY UPDATE marked_at = NOW(3)`,
    [[...FINISHED_MATCH_STATUSES]],
  );
}

// `markedBefore` is the DB clock as a string, passed back to clearDirtyPlayerPositionSeasons.
export async function getDirtyPlayerPositionSeasons() {
  await ensurePlayerPositionTables();
  const [[{ now }]] = await pool.query("SELECT DATE_FORMAT(NOW(3), '%Y-%m-%d %H:%i:%s.%f') AS now");
  const [rows] = await pool.query("SELECT season FROM player_position_dirty ORDER BY season");
  return { markedBefore: now, seasons: rows.map((row) => Number(row.season)) };
}

// Seasons marked again after markedBefore stay dirty for the next run.
export async function clearDirtyPlayerPositionSeasons(seasons, markedBefore) {
  if (!seasons?.length) {
    return;
  }

  await pool.query(
    "DELETE FROM player_position_dirty WHERE season IN (?) AND marked_at <= ?",
    [seasons, markedBefore],
  );
}

export async function hasPlayerPositions() {
  await ensurePlayerPositionTables();
  const [rows] = await pool.query("SELECT 1 FROM player_position LIMIT 1");
  return rows.length > 0;
}

/**
 * One page of finished matches' lineups, in match id order.
 * @param {{ seasons?: number[]|null, afterMatchId?: number, limit?: number }} options seasons null = all
 */
export async function getLineupsForPositionRebuild({ seasons = null, afterMatchId = 0, limit = 2000 } = {}) {
  const where = ["m.status IN (?)", "d.match_id > ?"];
  const params = [[...FINISHED_MATCH_STATUSES], Number(afterMatchId) || 0];

  if (Array.isArray(seasons)) {
    if (seasons.length === 0) {
      return [];
    }
    where.push("m.season IN (?)");
    params.push(seasons);
  }

  const [rows] = await pool.query(
    `SELECT
       d.match_id,
       d.lineups,
       m.season,
       DATE_FORMAT(m.match_date, '%Y-%m-%d') AS match_day,
       l.type AS league_type
     FROM match_details d
     INNER JOIN matches m ON m.id = d.match_id
     LEFT JOIN League l ON l.id = m.league_id
     WHERE ${where.join(" AND ")}
     ORDER BY d.match_id
     LIMIT ?`,
    [...params, Number(limit) || 2000],
  );

  return rows.map((row) => ({ ...row, lineups: parseJsonColumn(row.lineups) ?? [] }));
}

/**
 * Replaces player_position rows in one transaction: every row, or only the given seasons.
 * @param {{ playerId: number, season: number, playedSeason: number, scope: string, role: string, starts: number, firstStart: string|null, lastStart: string|null }[]} rows
 */
export async function replacePlayerPositions(rows, { seasons = null } = {}) {
  await ensurePlayerPositionTables();
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    if (Array.isArray(seasons)) {
      if (seasons.length > 0) {
        await conn.query("DELETE FROM player_position WHERE season IN (?)", [seasons]);
      }
    } else {
      await conn.query("DELETE FROM player_position");
    }

    for (const chunk of chunkRows(rows, 1000)) {
      await conn.query(
        "INSERT INTO player_position (player_id, season, played_season, scope, role, starts, first_start, last_start) VALUES ?",
        [chunk.map((row) => [row.playerId, row.season, row.playedSeason, row.scope, row.role, row.starts, row.firstStart, row.lastStart])],
      );
    }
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

export async function loadPlayerPositions() {
  await ensurePlayerPositionTables();
  const [rows] = await pool.query(
    `SELECT player_id, played_season, scope, role, starts,
       DATE_FORMAT(first_start, '%Y-%m-%d') AS first_start,
       DATE_FORMAT(last_start, '%Y-%m-%d') AS last_start
     FROM player_position`,
  );
  return rows;
}

// Player.position caches the main position's name (transfer lists read it in SQL).
export async function updatePlayerPositionCache(changes) {
  for (const chunk of chunkRows(changes || [], 500)) {
    await pool.query(
      `UPDATE Player
       SET position = CASE id ${chunk.map(() => "WHEN ? THEN ?").join(" ")} END
       WHERE id IN (?)`,
      [...chunk.flatMap(({ id, position }) => [id, position]), chunk.map(({ id }) => id)],
    );
  }
}

