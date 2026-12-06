// Removes near-duplicate rows from Player_Transfer.
//
// The API sometimes returns the same move twice with the date shifted by a day and/or a
// different type ("-" vs "FS"). The unique key (player_id, transfer_date, team_in_id, team_out_id)
// doesn't catch those, so they pile up. Rows are treated as duplicates when they share
// player + team_in + team_out and their dates are within WINDOW_DAYS of each other.
//
// Kept row per cluster: has a real type > newest api_updated_at > highest id.
//
// Usage (from repo root):
//   node backend/scripts/dedupe-transfers.js              # dry run, prints what would go
//   node backend/scripts/dedupe-transfers.js --apply      # actually deletes
//   node backend/scripts/dedupe-transfers.js --days=3     # custom date window (default 7)

import pool from "../config.js";

const APPLY = process.argv.includes("--apply");
const daysArg = process.argv.find((arg) => arg.startsWith("--days="));
const WINDOW_DAYS = daysArg ? Number(daysArg.split("=")[1]) : 7;
const DAY_MS = 24 * 60 * 60 * 1000;

function hasRealType(row) {
  const type = String(row.type ?? "").trim();
  return type !== "" && !/^[-–—]+$/.test(type) && type.toUpperCase() !== "N/A";
}

function toTime(value) {
  if (!value) return null;
  const time = new Date(value).getTime();
  return Number.isFinite(time) ? time : null;
}

// Higher = better candidate to keep.
function compareKeep(a, b) {
  const typeDiff = Number(hasRealType(a)) - Number(hasRealType(b));
  if (typeDiff) return typeDiff;
  const updatedDiff = (toTime(a.api_updated_at) ?? 0) - (toTime(b.api_updated_at) ?? 0);
  if (updatedDiff) return updatedDiff;
  return a.id - b.id;
}

function clusterByDate(rows) {
  // Rows without a date can't be compared by window; group all undated rows together.
  const undated = rows.filter((row) => toTime(row.transfer_date) === null);
  const dated = rows
    .filter((row) => toTime(row.transfer_date) !== null)
    .sort((a, b) => toTime(a.transfer_date) - toTime(b.transfer_date));

  const clusters = [];
  let current = [];
  for (const row of dated) {
    const prev = current[current.length - 1];
    if (prev && toTime(row.transfer_date) - toTime(prev.transfer_date) > WINDOW_DAYS * DAY_MS) {
      clusters.push(current);
      current = [];
    }
    current.push(row);
  }
  if (current.length) clusters.push(current);
  if (undated.length) clusters.push(undated);
  return clusters.filter((cluster) => cluster.length > 1);
}

function formatDate(value) {
  const time = toTime(value);
  return time === null ? "null" : new Date(time).toISOString().slice(0, 10);
}

async function main() {
  console.log(`Mode: ${APPLY ? "APPLY (deleting)" : "DRY RUN"} | window: ${WINDOW_DAYS} day(s)`);

  // Only load groups that have more than one row for the same player + clubs.
  const [rows] = await pool.query(`
    SELECT pt.id, pt.player_id, pt.player_name, pt.transfer_date, pt.type,
           pt.team_in_id, pt.team_in_name, pt.team_out_id, pt.team_out_name, pt.api_updated_at
    FROM Player_Transfer pt
    INNER JOIN (
      SELECT player_id, COALESCE(team_in_id, -1) AS tin, COALESCE(team_out_id, -1) AS tout
      FROM Player_Transfer
      GROUP BY player_id, COALESCE(team_in_id, -1), COALESCE(team_out_id, -1)
      HAVING COUNT(*) > 1
    ) dup
      ON dup.player_id = pt.player_id
     AND dup.tin = COALESCE(pt.team_in_id, -1)
     AND dup.tout = COALESCE(pt.team_out_id, -1)
  `);

  const groups = new Map();
  for (const row of rows) {
    const key = `${row.player_id}|${row.team_in_id ?? ""}|${row.team_out_id ?? ""}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  }

  const idsToDelete = [];
  let clusterCount = 0;
  for (const groupRows of groups.values()) {
    for (const cluster of clusterByDate(groupRows)) {
      clusterCount += 1;
      const keep = [...cluster].sort(compareKeep).pop();
      const drop = cluster.filter((row) => row.id !== keep.id);
      idsToDelete.push(...drop.map((row) => row.id));

      if (clusterCount <= 50) {
        const describe = (row) => `#${row.id} ${formatDate(row.transfer_date)} type=${row.type ?? "null"}`;
        console.log(
          `${keep.player_name} (${keep.player_id}): ${keep.team_out_name} -> ${keep.team_in_name}\n` +
          `   keep ${describe(keep)}\n` +
          drop.map((row) => `   drop ${describe(row)}`).join("\n"),
        );
      }
    }
  }

  if (clusterCount > 50) console.log(`... and ${clusterCount - 50} more cluster(s)`);
  console.log(`\nFound ${clusterCount} duplicate cluster(s), ${idsToDelete.length} row(s) to delete.`);

  if (!APPLY || idsToDelete.length === 0) {
    if (!APPLY && idsToDelete.length) console.log("Dry run only. Re-run with --apply to delete.");
    return;
  }

  let deleted = 0;
  for (let i = 0; i < idsToDelete.length; i += 1000) {
    const batch = idsToDelete.slice(i, i + 1000);
    const [result] = await pool.query("DELETE FROM Player_Transfer WHERE id IN (?)", [batch]);
    deleted += result.affectedRows;
  }
  console.log(`Deleted ${deleted} row(s).`);
}

main()
  .catch((error) => {
    console.error("dedupe-transfers failed:", error);
    process.exitCode = 1;
  })
  .finally(() => pool.end());
