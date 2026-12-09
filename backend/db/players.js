// Player table: catalog loads, inserts and profile updates.
import pool from "../config.js";
import { extractPlayerProfile, isValidPlayerId, mergeProfileValue } from "../lib/backend-helper.js";
import { allDBTeams, isAgeGroupNationalSide } from "../lib/catalog.js";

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
