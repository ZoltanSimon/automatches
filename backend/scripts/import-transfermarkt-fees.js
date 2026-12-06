// Fills missing transfer fees in Player_Transfer from the open Transfermarkt dataset
// (https://github.com/dcaribou/transfermarkt-datasets, CC0; snapshot up to July 2026).
//
// Each Transfermarkt transfer with a fee is matched to one of our rows by player name (and birth
// date when both sides have it), both clubs, and a transfer date within a window. Only rows whose
// `type` has no amount yet are touched ("N/A", "Transfer", "-", "Loan", ...); rows that say the
// move was free or a loan return are left alone, since a fee would contradict them.
//
// Usage (from repo root):
//   node --env-file-if-exists=.env backend/scripts/import-transfermarkt-fees.js            # dry run
//   node --env-file-if-exists=.env backend/scripts/import-transfermarkt-fees.js --apply    # write
//   node --env-file-if-exists=.env backend/scripts/import-transfermarkt-fees.js --revert=logs/transfermarkt-fees-<stamp>.json
// Options: --days=45 (max date gap), --samples=15 (examples printed per bucket), --refresh (re-download),
//          --override-free (also replace "Free" / "Free agent" / "Free Transfer" on the strictest matches)
//          --prefer-tm (also replace an existing amount that disagrees with Transfermarkt by >2%, strictest matches only)

import fs from "fs";
import os from "os";
import path from "path";
import zlib from "zlib";
import pool from "../config.js";
import {
  normalize, tokens, nameInitial, clubKey, clubsMatch, formatFee, hasAmount, parseFeeEuros, NO_FEE_TYPE, LOAN_TYPE, FREE_TYPE,
} from "../lib/transfer-matching.js";

const DATASET_BASE_URL = "https://pub-e682421888d945d684bcae8890b0ec20.r2.dev/data";
const CACHE_DIR = path.join(os.tmpdir(), "transfermarkt-datasets");
const CACHE_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

const args = process.argv.slice(2);
const argValue = (name, fallback) => {
  const match = args.find((arg) => arg.startsWith(`--${name}=`));
  return match ? match.slice(name.length + 3) : fallback;
};
const APPLY = args.includes("--apply");
const REFRESH = args.includes("--refresh");
// API-Football often says "Free" where a fee was paid (e.g. Rui Patrício to Wolves, €18M). With this
// flag such rows take the Transfermarkt fee, but only on the strictest match (birth date + both clubs).
const OVERRIDE_FREE = args.includes("--override-free");
const PREFER_TM = args.includes("--prefer-tm");
const REVERT_FILE = argValue("revert", "");
const MAX_DAYS = Number(argValue("days", 45));
const SAMPLES = Number(argValue("samples", 15));
const REPORT_FILE = argValue("report", "");
const DAY_MS = 24 * 60 * 60 * 1000;

// ---------------------------------------------------------------------------------------------
// Dataset download + CSV parsing

async function loadDatasetCsv(name) {
  fs.mkdirSync(CACHE_DIR, { recursive: true });
  const file = path.join(CACHE_DIR, `${name}.csv.gz`);
  const fresh = fs.existsSync(file) && Date.now() - fs.statSync(file).mtimeMs < CACHE_MAX_AGE_MS;

  if (REFRESH || !fresh) {
    console.log(`Downloading ${name}.csv.gz ...`);
    const response = await fetch(`${DATASET_BASE_URL}/${name}.csv.gz`, { signal: AbortSignal.timeout(120000) });
    if (!response.ok) {
      throw new Error(`Download of ${name}.csv.gz failed: HTTP ${response.status}`);
    }
    fs.writeFileSync(file, Buffer.from(await response.arrayBuffer()));
  }

  return parseCsv(zlib.gunzipSync(fs.readFileSync(file)).toString("utf8"));
}

function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = "";
  let quoted = false;

  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    if (quoted) {
      if (char === '"' && text[i + 1] === '"') {
        field += '"';
        i += 1;
      } else if (char === '"') {
        quoted = false;
      } else {
        field += char;
      }
    } else if (char === '"') {
      quoted = true;
    } else if (char === ",") {
      row.push(field);
      field = "";
    } else if (char === "\n" || char === "\r") {
      if (char === "\r" && text[i + 1] === "\n") i += 1;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else {
      field += char;
    }
  }
  if (field || row.length) {
    row.push(field);
    rows.push(row);
  }

  const [header, ...body] = rows;
  return body
    .filter((values) => values.length === header.length)
    .map((values) => Object.fromEntries(header.map((key, index) => [key, values[index]])));
}

// ---------------------------------------------------------------------------------------------

async function revert(file) {
  const log = JSON.parse(fs.readFileSync(file, "utf8"));
  let restored = 0;
  for (const change of log.changes) {
    const [result] = await pool.query(
      "UPDATE Player_Transfer SET type = ? WHERE id = ? AND type = ?",
      [change.oldType, change.id, change.newType],
    );
    restored += result.affectedRows;
  }
  console.log(`Reverted ${restored} of ${log.changes.length} row(s) from ${file}.`);
}

async function main() {
  if (REVERT_FILE) {
    await revert(REVERT_FILE);
    return;
  }

  console.log(`Mode: ${APPLY ? "APPLY" : "DRY RUN"} | max date gap: ${MAX_DAYS} day(s)${OVERRIDE_FREE ? " | overriding Free" : ""}`);

  const [tmTransfers, tmPlayers] = await Promise.all([loadDatasetCsv("transfers"), loadDatasetCsv("players")]);
  const birthByTmPlayer = new Map(tmPlayers.map((player) => [player.player_id, String(player.date_of_birth || "").slice(0, 10)]));
  const fees = tmTransfers
    .map((row) => ({ ...row, fee: Number(row.transfer_fee) }))
    .filter((row) => row.fee > 0 && /^\d{4}-\d{2}-\d{2}$/.test(row.transfer_date));
  console.log(`Transfermarkt: ${tmTransfers.length} transfers, ${fees.length} with a fee.`);

  const [ourRows] = await pool.query(`
    SELECT pt.id, pt.player_id, pt.player_name, pt.type, pt.team_in_name, pt.team_out_name,
           DATE_FORMAT(pt.transfer_date, '%Y-%m-%d') AS transfer_date,
           p.first_name, p.last_name, DATE_FORMAT(p.birth_date, '%Y-%m-%d') AS birth_date
    FROM Player_Transfer pt
    LEFT JOIN Player p ON p.id = pt.player_id
    WHERE pt.transfer_date IS NOT NULL`);
  console.log(`Ours: ${ourRows.length} dated transfer rows.`);

  // Index our rows by every name token (3+ chars) so each Transfermarkt row only checks namesakes.
  const byToken = new Map();
  for (const row of ourRows) {
    row.time = Date.parse(row.transfer_date);
    row.nameTokens = new Set([...tokens(row.player_name), ...tokens(row.first_name), ...tokens(row.last_name)]);
    row.initial = nameInitial(row.player_name);
    row.inClub = clubKey(row.team_in_name);
    row.outClub = clubKey(row.team_out_name);
    for (const token of row.nameTokens) {
      if (token.length < 3) continue;
      if (!byToken.has(token)) byToken.set(token, []);
      byToken.get(token).push(row);
    }
  }

  const stats = {
    matched: 0, rowsUpdated: 0, alreadyHasFee: 0, feeDiffers: 0, feeDiffersStrong: 0, conflictNoFeeType: 0, freeOverridable: 0, ambiguous: 0, noMatch: 0,
  };
  const samples = { matched: [], conflictNoFeeType: [], ambiguous: [], noMatch: [] };
  const feeDiffs = [];
  const changes = [];
  const claimed = new Set();
  const addSample = (bucket, text) => {
    if (samples[bucket].length < SAMPLES) samples[bucket].push(text);
  };

  // Biggest fees first, so if two Transfermarkt rows compete for one of ours, the bigger one wins.
  fees.sort((a, b) => b.fee - a.fee);

  for (const tm of fees) {
    const tmAllTokens = tokens(tm.player_name);
    const tmTokens = tmAllTokens.filter((token) => token.length >= 2);
    const tmTime = Date.parse(tm.transfer_date);
    const tmBirth = birthByTmPlayer.get(tm.player_id) || "";
    const tmIn = clubKey(tm.to_club_name);
    const tmOut = clubKey(tm.from_club_name);

    const candidates = new Set();
    for (const token of tmTokens) {
      for (const row of byToken.get(token) || []) candidates.add(row);
    }

    const scored = [];
    for (const row of candidates) {
      const dayGap = Math.abs(row.time - tmTime) / DAY_MS;
      if (dayGap > MAX_DAYS) continue;
      const birthKnown = Boolean(tmBirth && row.birth_date);
      // Transfermarkt's dates of birth are sometimes a day off (Hutchinson: 30 vs 29 Oct 2003).
      if (birthKnown && Math.abs(Date.parse(tmBirth) - Date.parse(row.birth_date)) > DAY_MS) continue;
      // "N. Kanté" vs "N'Golo Kanté": compare the initial against every token, one-letter ones too.
      // Skipped when the birth date matches, since Transfermarkt may use a nickname ("Taty" Castellanos).
      if (!birthKnown && row.initial && !tmAllTokens.some((token) => token.startsWith(row.initial))) continue;

      const inMatch = clubsMatch(tmIn, row.inClub);
      const outMatch = clubsMatch(tmOut, row.outClub);
      // Both clubs must match, or the destination club plus a matching birth date.
      if (!inMatch || (!outMatch && !birthKnown)) continue;

      const sharedName = tmTokens.filter((token) => row.nameTokens.has(token)).length;
      // A written-out first name that Transfermarkt doesn't have ("Filip" vs "Lazar") counts against.
      const displayTokens = tokens(row.player_name);
      const firstName = !row.initial && displayTokens.length >= 2 ? displayTokens[0] : null;
      const firstNamePenalty = firstName && !tmTokens.includes(firstName) ? 15 : 0;
      const score = (birthKnown ? 100 : 0) + (outMatch ? 50 : 0) + sharedName * 10
        + (row.initial ? 5 : 0) - firstNamePenalty - dayGap;
      scored.push({ row, score, dayGap, birthKnown, outMatch });
    }

    const label = `${tm.player_name} | ${tm.from_club_name} -> ${tm.to_club_name} | ${tm.transfer_date} | ${formatFee(tm.fee)}`;
    if (!scored.length) {
      stats.noMatch += 1;
      addSample("noMatch", label);
      continue;
    }

    scored.sort((a, b) => b.score - a.score);
    const [best] = scored;
    // Close runners-up are only fine when they're the same person: API-Football sometimes has one
    // player under two IDs, or the same move stored twice. Those rows all get the fee.
    const close = scored.filter((entry) => best.score - entry.score < 5);
    // (Every candidate already matched the clubs, name and date; same displayed name = same person.)
    const samePerson = (entry) => entry.row.player_id === best.row.player_id
      || normalize(entry.row.player_name) === normalize(best.row.player_name);
    if (!close.every(samePerson)) {
      stats.ambiguous += 1;
      addSample("ambiguous", `${label}\n      ? ${close.slice(0, 3).map((entry) => `#${entry.row.id} ${entry.row.player_name}`).join(" / ")}`);
      continue;
    }

    let applied = false;
    for (const { row } of close) {
      const ours = `#${row.id} ${row.player_name} | ${row.team_out_name} -> ${row.team_in_name} | ${row.transfer_date} | ${row.type ?? "null"}`;
      if (claimed.has(row.id)) continue;
      claimed.add(row.id);

      if (hasAmount(row.type)) {
        stats.alreadyHasFee += 1;
        const ourFee = parseFeeEuros(row.type);
        const differs = ourFee != null && Math.abs(ourFee - tm.fee) > Math.max(tm.fee, ourFee) * 0.02;
        if (!differs) continue;
        stats.feeDiffers += 1;
        // Only replace on a strong match: birth date and both clubs agree.
        const strong = best.birthKnown && best.outMatch;
        if (strong) stats.feeDiffersStrong += 1;
        feeDiffs.push({ diff: Math.abs(ourFee - tm.fee), text: `${label}\n      ours ${ours}${strong ? "" : "  [weak match, kept]"}` });
        if (!(PREFER_TM && strong)) continue;
        const newType = /^\s*loan/i.test(row.type) ? `Loan ${formatFee(tm.fee)}` : formatFee(tm.fee);
        stats.rowsUpdated += 1;
        applied = true;
        changes.push({
          id: row.id, oldType: row.type, newType, tmPlayerId: tm.player_id, tmDate: tm.transfer_date, tmFee: tm.fee,
          tm: label, ours, birthDateMatched: best.birthKnown, bothClubsMatched: best.outMatch, dayGap: Math.round(best.dayGap),
        });
        continue;
      }
      if (NO_FEE_TYPE.test(String(row.type || ""))) {
        const overridable = FREE_TYPE.test(String(row.type || "")) && best.birthKnown && best.outMatch;
        if (overridable) stats.freeOverridable += 1;
        if (!(overridable && OVERRIDE_FREE)) {
          stats.conflictNoFeeType += 1;
          addSample("conflictNoFeeType", `${label}\n      ours ${ours}${overridable ? "  [--override-free would set it]" : ""}`);
          continue;
        }
      }

      const newType = LOAN_TYPE.test(String(row.type || "")) ? `Loan ${formatFee(tm.fee)}` : formatFee(tm.fee);
      applied = true;
      stats.rowsUpdated += 1;
      addSample("matched", `${label}\n      -> ${ours}  =>  "${newType}"${best.birthKnown ? " [birth date]" : ""} [${Math.round(best.dayGap)}d]`);
      changes.push({
        id: row.id,
        oldType: row.type ?? null,
        newType,
        tmPlayerId: tm.player_id,
        tmDate: tm.transfer_date,
        tmFee: tm.fee,
        tm: label,
        ours,
        birthDateMatched: best.birthKnown,
        bothClubsMatched: best.outMatch,
        dayGap: Math.round(best.dayGap),
      });
    }
    if (applied) stats.matched += 1;
  }

  for (const [bucket, lines] of Object.entries(samples)) {
    if (!lines.length) continue;
    console.log(`\n--- ${bucket} (examples) ---`);
    lines.forEach((line) => console.log(`  ${line}`));
  }

  if (feeDiffs.length) {
    console.log(`\n--- feeDiffers (largest ${Math.min(SAMPLES, feeDiffs.length)} of ${feeDiffs.length}) ---`);
    feeDiffs.sort((a, b) => b.diff - a.diff).slice(0, SAMPLES).forEach(({ text }) => console.log(`  ${text}`));
  }

  console.log("\nSummary:", stats);
  console.log(`Rows that would get a fee: ${changes.length}`);

  if (REPORT_FILE) {
    fs.writeFileSync(REPORT_FILE, JSON.stringify(changes, null, 1));
    console.log(`Wrote ${changes.length} planned change(s) to ${REPORT_FILE}`);
  }

  if (!APPLY) {
    console.log("Dry run only. Re-run with --apply to write.");
    return;
  }

  fs.mkdirSync("logs", { recursive: true });
  const logFile = path.join("logs", `transfermarkt-fees-${new Date().toISOString().replace(/[:.]/g, "-")}.json`);
  fs.writeFileSync(logFile, JSON.stringify({ createdAt: new Date().toISOString(), changes }, null, 1));

  let updated = 0;
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    for (const change of changes) {
      // Only if the row still holds what we matched against.
      const [result] = await connection.query(
        "UPDATE Player_Transfer SET type = ? WHERE id = ? AND type <=> ?",
        [change.newType, change.id, change.oldType],
      );
      updated += result.affectedRows;
    }
    await connection.commit();
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }

  console.log(`Updated ${updated} row(s). Revert log: ${logFile}`);
  console.log(`Undo with: node --env-file-if-exists=.env backend/scripts/import-transfermarkt-fees.js --revert=${logFile}`);
}

main()
  .catch((error) => {
    console.error("import-transfermarkt-fees failed:", error);
    process.exitCode = 1;
  })
  .finally(() => pool.end());
