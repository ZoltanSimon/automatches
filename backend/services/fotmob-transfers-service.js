// Fills transfer fees (and adds moves API-Football doesn't have) from FotMob's club transfer pages.
//
// Each run fetches the transfer page of the clubs most in need (moves without a fee first), matches
// every FotMob move to our Player_Transfer rows and:
//   - sets the fee on rows with no amount ("€ 12.5M", "Loan € 2M"), or the label (Free / Loan) on
//     placeholder rows ("N/A", "-", "Transfer");
//   - never changes a row that already has an amount or says Free / Return from loan;
//   - inserts a move we don't have, as source 'fotmob', only when both clubs are in the club map
//     and the player resolves to exactly one of ours by full name.
// Every write is logged to logs/fotmob-transfers-<stamp>.json; revertFotmobTransfers() undoes a run.
import fs from "fs";
import path from "path";
import pool from "../config.js";
import { ensureTransferSourceColumn } from "../data-access.js";
import {
  ensureFotmobSchema,
  getFotmobPlayerMap,
  loadFotmobTeamMap,
  saveFotmobPlayerIds,
} from "../fotmob-data-access.js";
import { fetchFotmobPage, FotmobBlockedError } from "../lib/fotmob-client.js";
import {
  DAY_MS,
  clubKey,
  clubsMatch,
  formatFee,
  fullNameMatch,
  hasAmount,
  LOAN_TYPE,
  nameInitial,
  NO_FEE_TYPE,
  parseFeeEuros,
  PLACEHOLDER_TYPE,
  tokens,
} from "../lib/transfer-matching.js";

// Moves older than this are ignored: about 7 months back always covers the last two windows.
export function defaultSince(now = new Date()) {
  return new Date(now.getTime() - 210 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
}
const MATCH_WINDOW_DAYS = 45;
const AMBIGUOUS_MARGIN = 5;

// Transfer windows: Jun–Sep and Jan–Feb get more pages per night and a shorter revisit interval.
export function transferWindowSettings(date = new Date()) {
  const month = date.getUTCMonth() + 1;
  const inWindow = (month >= 6 && month <= 9) || month <= 2;
  return inWindow ? { limit: 300, revisitDays: 3 } : { limit: 100, revisitDays: 14 };
}

// ---------------------------------------------------------------------------------------------
// Parsing

// FotMob's description of a move -> { kind: "fee" | "free" | "loan" | "return" | "unknown", euros }
export function classifyFotmobMove(move) {
  const feeText = String(move?.fee?.feeText || move?.fee?.localizedFeeText || "").toLowerCase();
  const typeText = String(move?.transferType?.text || "").toLowerCase();
  const euros = Number(move?.fee?.value);
  const loan = Boolean(move?.onLoan) || /loan/.test(typeText) || feeText === "on loan";
  if (/back from loan|loan end|end of loan|return/.test(`${typeText} ${feeText}`)) {
    return { kind: "return", loan: false, euros: null };
  }
  if (Number.isFinite(euros) && euros > 0) {
    return { kind: "fee", loan, euros };
  }
  if (/free/.test(feeText)) {
    return { kind: "free", loan: false, euros: null };
  }
  if (loan) {
    return { kind: "loan", loan: true, euros: null };
  }
  return { kind: "unknown", loan: false, euros: null };
}

// Moves from a club transfer page ("Players in" + "Players out"; contract extensions skipped).
export function parseTeamTransfers(pageProps, fotmobTeamId) {
  const team = pageProps?.fallback?.[`team-${fotmobTeamId}`]
    ?? Object.values(pageProps?.fallback || {}).find((value) => value?.details?.id === Number(fotmobTeamId));
  const lists = team?.transfers?.data || {};
  const moves = [];
  for (const [listName, list] of Object.entries(lists)) {
    if (!/players (in|out)/i.test(listName) || !Array.isArray(list)) continue;
    for (const move of list) {
      if (move?.contractExtension) continue;
      const date = String(move?.transferDate || "").slice(0, 10);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !move?.playerId || !move?.name) continue;
      moves.push({
        fotmobPlayerId: Number(move.playerId),
        name: move.name,
        date,
        fromId: Number(move.fromClubId) || null,
        fromName: move.fromClubFullName || move.fromClub || "",
        toId: Number(move.toClubId) || null,
        toName: move.toClubFullName || move.toClub || "",
        ...classifyFotmobMove(move),
      });
    }
  }
  return moves;
}

// The type we would store for this move ("€ 12.5M", "Loan € 2M", "Free", "Loan"), or null.
export function fotmobTypeFor(move) {
  if (move.kind === "fee") return move.loan ? `Loan ${formatFee(move.euros)}` : formatFee(move.euros);
  if (move.kind === "free") return "Free";
  if (move.kind === "loan") return "Loan";
  return null;
}

// What to do with one of our rows given FotMob's move: { action: "fee" | "label" | "keep" | "conflict", newType }
export function decideRowUpdate(row, move) {
  const ourType = String(row.type ?? "");
  const newType = fotmobTypeFor(move);
  if (!newType) return { action: "keep" };
  if (hasAmount(ourType)) {
    const ours = parseFeeEuros(ourType);
    const differs = move.kind === "fee" && ours != null
      && Math.abs(ours - move.euros) > Math.max(ours, move.euros) * 0.02;
    return { action: differs ? "conflict" : "keep" };
  }
  if (NO_FEE_TYPE.test(ourType)) {
    return { action: move.kind === "fee" ? "conflict" : "keep" };
  }
  if (move.kind === "fee") {
    // Ours says loan but FotMob a permanent deal (often a loan's obligation to buy): leave it.
    if (LOAN_TYPE.test(ourType) && !move.loan) return { action: "conflict" };
    return { action: "fee", newType };
  }
  if (PLACEHOLDER_TYPE.test(ourType) || !ourType.trim()) {
    return { action: "label", newType };
  }
  return { action: "keep" };
}

// ---------------------------------------------------------------------------------------------
// Matching

// Our rows that could be this move: same player (by FotMob ID or name), clubs agreeing (by club map
// ID when both sides are mapped, by name otherwise), date within 45 days. Best first.
export function scoreCandidates(move, rows, { teamMap, knownPlayerId = null }) {
  const ourIn = move.toId ? teamMap.fromFotmob.get(move.toId) : undefined;
  const ourOut = move.fromId ? teamMap.fromFotmob.get(move.fromId) : undefined;
  const moveTime = Date.parse(move.date);
  const moveTokens = tokens(move.name).filter((token) => token.length >= 2);
  const inKey = clubKey(move.toName);
  const outKey = clubKey(move.fromName);

  const scored = [];
  for (const row of rows) {
    if (!row.transfer_date) continue;
    const dayGap = Math.abs(Date.parse(row.transfer_date) - moveTime) / DAY_MS;
    if (dayGap > MATCH_WINDOW_DAYS) continue;

    const inMatch = ourIn !== undefined ? Number(row.team_in_id) === ourIn : clubsMatch(inKey, clubKey(row.team_in_name));
    const outMatch = ourOut !== undefined ? Number(row.team_out_id) === ourOut : clubsMatch(outKey, clubKey(row.team_out_name));
    if (!inMatch || !outMatch) continue;

    const byId = knownPlayerId !== null && Number(row.player_id) === knownPlayerId;
    if (!byId) {
      const rowTokens = new Set([...tokens(row.player_name), ...tokens(row.first_name), ...tokens(row.last_name)]);
      const shared = moveTokens.filter((token) => token.length >= 3 && rowTokens.has(token)).length;
      if (!shared) continue;
      const initial = nameInitial(row.player_name);
      if (initial && !tokens(move.name).some((token) => token.startsWith(initial))) continue;
    }
    const sharedNames = moveTokens.filter((token) => tokens(row.player_name).includes(token)).length;
    const score = (byId ? 100 : 0) + sharedNames * 10 - dayGap;
    scored.push({ row, score, dayGap, byId });
  }
  return scored.sort((a, b) => b.score - a.score);
}

// ---------------------------------------------------------------------------------------------
// Data

async function getClubsDue({ teamIds, limit, revisitDays, since }) {
  if (!teamIds.length) return [];
  const [rows] = await pool.query(
    `SELECT t.ID AS id, t.name, t.fotmob_transfers_updated, COALESCE(g.gap, 0) AS gap
     FROM Team t
     LEFT JOIN (
       SELECT team_in_id AS id, COUNT(*) AS gap
       FROM Player_Transfer
       WHERE transfer_date >= ? AND NOT (COALESCE(type, '') REGEXP '[0-9]')
       GROUP BY team_in_id
     ) g ON g.id = t.ID
     WHERE t.ID IN (?)
       AND (t.fotmob_transfers_updated IS NULL OR t.fotmob_transfers_updated < NOW() - INTERVAL ? DAY)
     ORDER BY gap DESC, t.fotmob_transfers_updated IS NOT NULL, t.fotmob_transfers_updated ASC
     LIMIT ?`,
    [since, teamIds, revisitDays, limit],
  );
  return rows;
}

async function getClubRows(teamId, since) {
  const [rows] = await pool.query(
    `SELECT pt.id, pt.player_id, pt.player_name, pt.type, pt.team_in_id, pt.team_out_id, pt.team_in_name,
            pt.team_out_name, DATE_FORMAT(pt.transfer_date, '%Y-%m-%d') AS transfer_date,
            p.first_name, p.last_name
     FROM Player_Transfer pt
     LEFT JOIN Player p ON p.id = pt.player_id
     WHERE (pt.team_in_id = ? OR pt.team_out_id = ?) AND pt.transfer_date >= ?`,
    [teamId, teamId, since],
  );
  return rows;
}

// The one player of ours this FotMob name can be, among players tied to either club. null if
// there are none or several.
async function resolvePlayerForInsert(move, ourIn, ourOut) {
  const [rows] = await pool.query(
    `SELECT DISTINCT p.id, p.name, p.first_name, p.last_name
     FROM Player p
     WHERE p.club IN (?)
        OR p.id IN (SELECT player_id FROM Player_Transfer WHERE team_in_id IN (?) OR team_out_id IN (?))`,
    [[ourIn, ourOut], [ourIn, ourOut], [ourIn, ourOut]],
  );
  const matches = rows.filter((player) => {
    const fullName = [player.first_name, player.last_name].filter(Boolean).join(" ");
    return fullNameMatch(fullName || player.name, move.name) || fullNameMatch(move.name, fullName || player.name);
  });
  return matches.length === 1 ? matches[0] : null;
}

async function hasNearbyRow(playerId, ourIn, ourOut, date) {
  const [rows] = await pool.query(
    `SELECT id FROM Player_Transfer
     WHERE player_id = ? AND team_in_id <=> ? AND team_out_id <=> ?
       AND (transfer_date IS NULL OR ABS(DATEDIFF(transfer_date, ?)) <= ?)
     LIMIT 1`,
    [playerId, ourIn, ourOut, date, MATCH_WINDOW_DAYS],
  );
  return rows.length > 0;
}

async function getTeamNames(ids) {
  const [rows] = await pool.query("SELECT ID, name FROM Team WHERE ID IN (?)", [ids]);
  return new Map(rows.map((row) => [Number(row.ID), row.name]));
}

// ---------------------------------------------------------------------------------------------
// Run

export async function runFotmobTransfers({
  dryRun = false,
  limit = null,
  since = defaultSince(),
  logDir = "logs",
  log = console.log,
} = {}) {
  await ensureFotmobSchema();
  await ensureTransferSourceColumn();
  const settings = transferWindowSettings();
  const pageLimit = Number(limit) > 0 ? Number(limit) : settings.limit;
  const teamMap = await loadFotmobTeamMap();
  const clubs = await getClubsDue({
    teamIds: [...teamMap.toFotmob.keys()],
    limit: pageLimit,
    revisitDays: settings.revisitDays,
    since,
  });

  const stats = {
    dryRun, clubs: clubs.length, pages: 0, movesSeen: 0, feesSet: 0, labelsSet: 0, inserted: 0, kept: 0,
    conflicts: 0, ambiguous: 0, unmatched: 0, errors: 0, blocked: false, revertLog: null,
  };
  const changes = [];
  const report = { conflicts: [], ambiguous: [], unmatched: [], inserted: [] };
  const seenMoves = new Set();
  const playerIdsToSave = [];
  const now = new Date();

  for (const club of clubs) {
    const fotmobTeamId = teamMap.toFotmob.get(Number(club.id));
    let page;
    try {
      page = await fetchFotmobPage(`/teams/${fotmobTeamId}/transfers`);
    } catch (error) {
      if (error instanceof FotmobBlockedError) {
        stats.blocked = true;
        log(`[fotmob-transfers] ${error.message}`);
        break;
      }
      stats.errors += 1;
      log(`[fotmob-transfers] ${club.name} (FotMob ${fotmobTeamId}) failed: ${error.message}`);
      continue;
    }
    stats.pages += 1;

    const moves = page ? parseTeamTransfers(page, fotmobTeamId).filter((move) => move.date >= since) : [];
    const rows = moves.length ? await getClubRows(Number(club.id), shiftDate(since, -MATCH_WINDOW_DAYS)) : [];
    const knownPlayers = await getFotmobPlayerMap([...new Set(moves.map((move) => move.fotmobPlayerId))]);

    for (const move of moves) {
      const key = `${move.fotmobPlayerId}|${move.date}|${move.fromId}|${move.toId}`;
      if (seenMoves.has(key)) continue;
      seenMoves.add(key);
      stats.movesSeen += 1;
      const label = `${move.name} | ${move.fromName} -> ${move.toName} | ${move.date} | ${fotmobTypeFor(move) ?? move.kind}`;

      const knownPlayerId = knownPlayers.get(move.fotmobPlayerId) ?? null;
      const scored = scoreCandidates(move, rows, { teamMap, knownPlayerId });
      if (scored.length) {
        const [best] = scored;
        const tied = scored.filter((entry) => Number(entry.row.player_id) !== Number(best.row.player_id)
          && best.score - entry.score < AMBIGUOUS_MARGIN);
        // API-Football sometimes has one person under two player ids, each with the same move.
        // Same date and same clubs means it's one move either way: update every copy, but don't
        // record whose FotMob id it is.
        const sameMove = (entry) => entry.row.transfer_date === best.row.transfer_date
          && Number(entry.row.team_in_id) === Number(best.row.team_in_id)
          && Number(entry.row.team_out_id) === Number(best.row.team_out_id);
        if (tied.length && !tied.every(sameMove)) {
          const rival = tied[0];
          stats.ambiguous += 1;
          report.ambiguous.push(`${label} ? #${best.row.id} ${best.row.player_name} / #${rival.row.id} ${rival.row.player_name}`);
          continue;
        }
        if (!knownPlayerId && !tied.length) {
          playerIdsToSave.push({ fotmobPlayerId: move.fotmobPlayerId, playerId: Number(best.row.player_id) });
        }

        const decision = decideRowUpdate(best.row, move);
        if (decision.action === "conflict") {
          stats.conflicts += 1;
          report.conflicts.push(`${label} | ours #${best.row.id} ${best.row.type}`);
          continue;
        }
        if (decision.action === "keep") {
          stats.kept += 1;
          continue;
        }
        if (decision.action === "fee") stats.feesSet += 1;
        else stats.labelsSet += 1;
        for (const { row } of [best, ...tied]) {
          if (row !== best.row && decideRowUpdate(row, move).newType !== decision.newType) continue;
          changes.push({ action: "update", id: row.id, oldType: row.type ?? null, newType: decision.newType, fotmob: label });
          if (!dryRun) {
            await pool.query("UPDATE Player_Transfer SET type = ? WHERE id = ? AND type <=> ?", [decision.newType, row.id, row.type ?? null]);
          }
          row.type = decision.newType;
        }
        continue;
      }

      // Not in our data: add it when it's certain whose move it is.
      const ourIn = move.toId ? teamMap.fromFotmob.get(move.toId) : undefined;
      const ourOut = move.fromId ? teamMap.fromFotmob.get(move.fromId) : undefined;
      if (move.kind === "return" || ourIn === undefined || ourOut === undefined) {
        stats.unmatched += 1;
        report.unmatched.push(`${label}${ourIn === undefined || ourOut === undefined ? " [club not mapped]" : ""}`);
        continue;
      }
      const player = knownPlayerId
        ? { id: knownPlayerId, name: null }
        : await resolvePlayerForInsert(move, ourIn, ourOut);
      if (!player || await hasNearbyRow(Number(player.id), ourIn, ourOut, move.date)) {
        stats.unmatched += 1;
        report.unmatched.push(`${label}${player ? " [nearby row exists]" : " [player not resolved]"}`);
        continue;
      }

      const teamNames = await getTeamNames([ourIn, ourOut]);
      const [[stored] = []] = player.name ? [[player]] : await pool.query("SELECT name FROM Player WHERE id = ?", [player.id]);
      const insert = {
        playerId: Number(player.id),
        playerName: stored?.name || move.name,
        date: move.date,
        type: fotmobTypeFor(move) ?? "N/A",
        teamInId: ourIn,
        teamInName: teamNames.get(ourIn) ?? move.toName,
        teamOutId: ourOut,
        teamOutName: teamNames.get(ourOut) ?? move.fromName,
      };
      stats.inserted += 1;
      report.inserted.push(`${label} => player #${insert.playerId} ${insert.playerName}`);
      if (!knownPlayerId) {
        playerIdsToSave.push({ fotmobPlayerId: move.fotmobPlayerId, playerId: insert.playerId });
      }
      if (dryRun) {
        changes.push({ action: "insert", id: null, ...insert, fotmob: label });
        continue;
      }
      const [result] = await pool.query(
        `INSERT INTO Player_Transfer
           (player_id, player_name, transfer_date, type, team_in_id, team_in_name, team_out_id, team_out_name, source)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'fotmob')
         ON DUPLICATE KEY UPDATE id = id`,
        [insert.playerId, insert.playerName, insert.date, insert.type, insert.teamInId, insert.teamInName, insert.teamOutId, insert.teamOutName],
      );
      if (result.affectedRows === 1 && result.insertId) {
        changes.push({ action: "insert", id: result.insertId, ...insert, fotmob: label });
      }
    }

    if (!dryRun) {
      await pool.query("UPDATE Team SET fotmob_transfers_updated = ? WHERE ID = ?", [now, club.id]);
    }
  }

  if (!dryRun && playerIdsToSave.length) {
    await saveFotmobPlayerIds(playerIdsToSave);
  }

  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  fs.mkdirSync(logDir, { recursive: true });
  if (changes.length || dryRun) {
    const file = path.join(logDir, `fotmob-transfers-${dryRun ? "dryrun-" : ""}${stamp}.json`);
    fs.writeFileSync(file, JSON.stringify({ createdAt: new Date().toISOString(), dryRun, stats, changes, report }, null, 1));
    stats.revertLog = file;
  }
  log(`[fotmob-transfers] Done.`, stats);
  return stats;
}

function shiftDate(isoDate, days) {
  const date = new Date(`${isoDate}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

// Undoes a run: types go back where they still hold the value we wrote; inserted rows are deleted
// while they're still ours (API-Football hasn't taken them over).
export async function revertFotmobTransfers(file) {
  const logData = JSON.parse(fs.readFileSync(file, "utf8"));
  if (logData.dryRun) {
    throw new Error("That log is from a dry run; nothing to revert.");
  }
  let restored = 0;
  let deleted = 0;
  for (const change of logData.changes) {
    if (change.action === "update") {
      const [result] = await pool.query(
        "UPDATE Player_Transfer SET type = ? WHERE id = ? AND type = ?",
        [change.oldType, change.id, change.newType],
      );
      restored += result.affectedRows;
    } else if (change.action === "insert" && change.id) {
      const [result] = await pool.query("DELETE FROM Player_Transfer WHERE id = ? AND source = 'fotmob'", [change.id]);
      deleted += result.affectedRows;
    }
  }
  return { restored, deleted, total: logData.changes.length };
}
