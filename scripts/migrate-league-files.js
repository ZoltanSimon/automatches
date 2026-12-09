// One-time rename of old-format league files ("39.json") to "{leagueID}_{season}.json",
// using the season stored inside each file. See backend/lib/league-files.js.
//
//   npm run migrate:league-files            preview only
//   npm run migrate:league-files -- --apply rename the files
//
// When both "39.json" and "39_2026.json" hold season 2026, the newer one is kept as
// "39_2026.json" and the other is deleted.
import path from "path";
import fs from "fs/promises";
import { networkPath } from "../backend/config.js";
import { leagueFileSeason, leagueSeasonFileName } from "../backend/lib/league-files.js";

const leaguesDir = path.join(networkPath, "leagues");
const apply = process.argv.includes("--apply");
const LEGACY_NAME = /^(\d+)\.json$/;

async function mtime(filePath) {
  try {
    return (await fs.stat(filePath)).mtimeMs;
  } catch {
    return null;
  }
}

async function main() {
  const names = (await fs.readdir(leaguesDir)).filter((name) => LEGACY_NAME.test(name));
  const counts = { renamed: 0, replacedOlder: 0, droppedOlderLegacy: 0, skipped: 0 };

  console.log(`${apply ? "Migrating" : "Previewing"} ${names.length} old-format league files in ${leaguesDir}`);

  for (const name of names) {
    const leagueID = Number(LEGACY_NAME.exec(name)[1]);
    const legacyPath = path.join(leaguesDir, name);

    let season;
    try {
      season = leagueFileSeason(JSON.parse(await fs.readFile(legacyPath, "utf8")));
    } catch (error) {
      console.warn(`  skip ${name}: unreadable (${error.message})`);
      counts.skipped += 1;
      continue;
    }
    if (season === null) {
      console.warn(`  skip ${name}: no fixtures, so no season to name it by`);
      counts.skipped += 1;
      continue;
    }

    const targetName = leagueSeasonFileName(leagueID, season);
    const targetPath = path.join(leaguesDir, targetName);
    const targetTime = await mtime(targetPath);

    if (targetTime === null) {
      console.log(`  ${name} -> ${targetName}`);
      counts.renamed += 1;
      if (apply) await fs.rename(legacyPath, targetPath);
    } else if ((await mtime(legacyPath)) > targetTime) {
      console.log(`  ${name} -> ${targetName} (replaces an older ${targetName})`);
      counts.replacedOlder += 1;
      if (apply) await fs.rename(legacyPath, targetPath);
    } else {
      console.log(`  ${name}: ${targetName} is newer, deleting ${name}`);
      counts.droppedOlderLegacy += 1;
      if (apply) await fs.unlink(legacyPath);
    }
  }

  console.log(apply ? "Done." : "Preview only. Run with --apply to make these changes.", counts);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
