// Transfer table: saving, de-duplication and the paged transfer list.
import pool from "../config.js";
import { addColumnIfMissing } from "../fotmob-data-access.js";
import { isValidPlayerId } from "../lib/backend-helper.js";
import { isAgeGroupNationalSide } from "../lib/catalog.js";
import { hasLogo } from "../lib/image-files.js";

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
