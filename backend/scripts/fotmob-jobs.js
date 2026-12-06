// Manual runs of the nightly FotMob jobs (the scheduled task calls /api/fotmob-nightly instead).
//
//   node --env-file-if-exists=.env backend/scripts/fotmob-jobs.js sync [--backlog=25] [--leagues=39,78]
//   node --env-file-if-exists=.env backend/scripts/fotmob-jobs.js match-data [--limit=300]
//   node --env-file-if-exists=.env backend/scripts/fotmob-jobs.js transfers --dry-run [--limit=20]
//   node --env-file-if-exists=.env backend/scripts/fotmob-jobs.js transfers
//   node --env-file-if-exists=.env backend/scripts/fotmob-jobs.js revert --file=logs/fotmob-transfers-<stamp>.json
//
// Runs in its own process, so it doesn't share the app's FotMob rate limit: don't run it while the
// nightly task is running.
import pool from "../config.js";
import { loadLeagues, loadTeams } from "../data-access.js";
import { setCatalog } from "../lib/catalog.js";
import { runFotmobBackfillNow } from "../services/fotmob-backfill-service.js";
import { syncFotmobLeagues } from "../services/fotmob-team-map-service.js";
import { revertFotmobTransfers, runFotmobTransfers } from "../services/fotmob-transfers-service.js";

const [command, ...args] = process.argv.slice(2);
const argValue = (name) => args.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3);

async function main() {
  switch (command) {
    case "sync": {
      const leagueIds = argValue("leagues")?.split(",").map(Number).filter(Boolean) ?? null;
      await syncFotmobLeagues({ backlogPages: Number(argValue("backlog") ?? 25), leagueIds });
      break;
    }
    case "match-data": {
      setCatalog({ teams: await loadTeams(), leagues: await loadLeagues() });
      const result = await runFotmobBackfillNow({ limit: Number(argValue("limit") ?? 300) });
      console.log(result);
      break;
    }
    case "transfers": {
      const result = await runFotmobTransfers({
        dryRun: args.includes("--dry-run"),
        limit: Number(argValue("limit")) || null,
        since: argValue("since") || undefined,
      });
      if (result.revertLog) console.log(`Log: ${result.revertLog}`);
      break;
    }
    case "revert": {
      const file = argValue("file");
      if (!file) throw new Error("--file=<log> is required");
      console.log(await revertFotmobTransfers(file));
      break;
    }
    default:
      console.log("Commands: sync | match-data | transfers [--dry-run] | revert --file=<log>");
      process.exitCode = 1;
  }
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => pool.end());
