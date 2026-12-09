// Team squads stored on the Team table.
import pool from "../config.js";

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
