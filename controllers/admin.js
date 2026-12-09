import { onClick, requireInput, runAction } from "./admin-actions.js";
import { getStoredSeason, setActiveLeague } from "./admin-leagues.js";
import { applyMissingXgFilters } from "./admin-missing-xg.js";
import "./admin-fotmob-backfill.js";
import { createDataTable } from "../components/table/data-table.js";
import { CURRENT_SEASON } from "../shared/defaults.js";
import { download, showToast, addLeagues, selectedLeagues, copyText, copyToClipboard } from "../common-functions.js";
import { matchesToCanvas, matchList } from "../components/match-list.js";
import { make_base, drawPastedImage } from "../instapics.js";
import { standingsToCanvas, leagueStandings } from "../components/league-standings.js";
import { addText, buildResults } from "../autotext.js";
import { playerGoalList, playerListToCanvas } from "../components/player-list.js";
import { oneFixture } from "../components/match-details.js";
import { addMatchStats, matchStatsToCanvas } from "../components/match-numbers.js";
import { addSquad } from "../../components/team-squad.js";

// ---------- Remembered UI state (open groups, graphics column) ----------

const ADMIN_UI_STATE_KEY = "gf-admin-ui";

function readUiState() {
  try {
    return JSON.parse(localStorage.getItem(ADMIN_UI_STATE_KEY)) || {};
  } catch {
    return {};
  }
}

function writeUiState(patch) {
  try {
    localStorage.setItem(ADMIN_UI_STATE_KEY, JSON.stringify({ ...readUiState(), ...patch }));
  } catch {
    // storage unavailable, state just isn't remembered
  }
}

const adminGrid = document.getElementById("admin-grid");
const toggleGraphicsButton = document.getElementById("toggle-graphics");

function setGraphicsCollapsed(collapsed) {
  adminGrid?.classList.toggle("graphics-collapsed", collapsed);
  if (toggleGraphicsButton) {
    toggleGraphicsButton.textContent = collapsed ? "Show" : "Hide";
  }
}

{
  const uiState = readUiState();
  const openGroups = uiState.openGroups || {};
  document.querySelectorAll("details[data-persist][id]").forEach((details) => {
    if (details.id in openGroups) {
      details.open = Boolean(openGroups[details.id]);
    }
    details.addEventListener("toggle", () => {
      writeUiState({ openGroups: { ...(readUiState().openGroups || {}), [details.id]: details.open } });
    });
  });

  setGraphicsCollapsed(Boolean(uiState.graphicsCollapsed));
  toggleGraphicsButton?.addEventListener("click", () => {
    const collapsed = !adminGrid.classList.contains("graphics-collapsed");
    setGraphicsCollapsed(collapsed);
    writeUiState({ graphicsCollapsed: collapsed });
  });
}

// ---------- Matches on a date ----------

// Lives here rather than in common-functions.js: only the admin page lists matches
// for a day, and importing match-list.js there pulled the canvas code into every page.
async function showMatchesOnDate(date, showID) {
  const response = await fetch(`/api/get-matches-on-day?matchDate=${date}`);
  const matches = await response.json();

  if (matches.length > 0) matchList(matches, showID);
}


function toIsoDay(date) {
  const local = new Date(date.getTime() - date.getTimezoneOffset() * 60000);
  return local.toISOString().slice(0, 10);
}

const matchesDateInput = document.getElementById("matches-date");
if (matchesDateInput) {
  matchesDateInput.value = toIsoDay(new Date());
}

onClick("show-matches-on-date", async () => {
  const day = requireInput("matches-date", "Pick a date first.");
  if (!day) {
    return;
  }
  document.getElementById("fixtures-info").innerHTML = "";
  await showMatchesOnDate(day, true);
});

onClick("refetch-day", async (button) => {
  const day = requireInput("matches-date", "Pick a date first.");
  if (!day) {
    return;
  }
  await runAction(button, {
    label: `Refetch day ${day}`,
    url: `/api/refetch-day?date=${encodeURIComponent(day)}`,
    confirmText: `Refetch every tracked fixture on ${day} from the API?`,
    summarize: (data) => `Saved ${data.savedCount}/${data.requested} matches.`,
  });
});

await showMatchesOnDate(new Date(), true);
addLeagues("admin", true);

document.querySelectorAll(".admin-league-to-select").forEach((element) => {
  element.addEventListener("click", () => {
    const leagueID = Number(element.id.replace("img-", ""));
    if (selectedLeagues.includes(leagueID)) {
      setActiveLeague(leagueID);
    } else {
      const fallbackLeagueID = selectedLeagues[0] ?? null;
      setActiveLeague(fallbackLeagueID);
    }

    const missingXgPanel = document.getElementById("missing-xg-panel");
    if (missingXgPanel && !missingXgPanel.hidden) {
      applyMissingXgFilters();
    }
  });
});

const matchListDiv = document.getElementById("match-list");
if (matchListDiv) {
  matchListDiv.style.visibility = "visible";
}

function selectLeagueElements(leagueElements) {
  document.querySelectorAll("#league-list .admin-league-to-select").forEach((element) => {
    element.classList.remove("selected-league");
  });

  selectedLeagues.length = 0;
  for (const league of leagueElements) {
    league.classList.add("selected-league");
    const leagueID = Number(league.id.split("img-")[1]);
    if (!Number.isFinite(leagueID)) {
      continue;
    }
    selectedLeagues.push(leagueID);
    getStoredSeason(leagueID);
  }

  setActiveLeague(selectedLeagues[0] ?? null);
  const missingXgPanel = document.getElementById("missing-xg-panel");
  if (missingXgPanel && !missingXgPanel.hidden) {
    applyMissingXgFilters();
  }
}

function groupImagesIntoRows(images) {
  const rows = [];
  for (const image of images) {
    const top = image.getBoundingClientRect().top;
    const existing = rows.find((row) => Math.abs(row.top - top) <= 8);
    if (existing) {
      existing.images.push(image);
      continue;
    }
    rows.push({ top, images: [image] });
  }
  return rows;
}

function addLeagueRowSelectButtons() {
  const containers = ["league-list-league", "league-list-cup", "league-list-nt"]
    .map((id) => document.getElementById(id))
    .filter(Boolean);
  // Fill the picker width left over by the season panel, minus room for each row's Select button
  const toolbar = document.querySelector(".admin-league-toolbar");
  const sidePanel = document.querySelector(".admin-league-side");
  const availableWidth = (toolbar?.clientWidth ?? 0) - (sidePanel?.offsetWidth ?? 0) - 16 - 70;
  const iconRowWidth = Math.max(450, availableWidth);

  for (const container of containers) {
    container.style.width = `${iconRowWidth}px`;
  }
  document.getElementById("league-list")?.getBoundingClientRect();

  const plans = containers.map((container) => ({
    container,
    rows: groupImagesIntoRows([...container.querySelectorAll("img.admin-league-to-select")]),
  }));

  for (const { container, rows } of plans) {
    container.style.width = "";
    const rowElements = rows
      .filter((row) => row.images.length > 0)
      .map((row) => {
        const rowEl = document.createElement("div");
        rowEl.className = "admin-league-row";
        rowEl.append(...row.images);

        const button = document.createElement("button");
        button.type = "button";
        button.className = "select-league-row";
        button.textContent = "Select";
        button.title = "Select this row";
        button.addEventListener("click", () => {
          selectLeagueElements(row.images);
        });
        rowEl.append(button);
        return rowEl;
      });

    container.replaceChildren(...rowElements);
  }
}

await Promise.all(
  [...document.querySelectorAll("#league-list img.admin-league-to-select")].map((img) => {
    if (img.complete) {
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      img.addEventListener("load", resolve, { once: true });
      img.addEventListener("error", resolve, { once: true });
    });
  }),
);
{
  // Rows are built from measured icon positions, so the picker must be open while measuring
  const leaguePicker = document.getElementById("admin-league-picker");
  const wasOpen = leaguePicker?.open ?? true;
  if (leaguePicker && !wasOpen) {
    leaguePicker.open = true;
  }
  addLeagueRowSelectButtons();
  if (leaguePicker && !wasOpen) {
    leaguePicker.open = false;
  }
}

document.getElementById("select-all-leagues").onclick = function () {
  const allTheLeagues = document
    .getElementById("league-list")
    .querySelectorAll("img");
  selectLeagueElements([...allTheLeagues].slice(0, 10));
};

onClick("clear-leagues", () => {
  selectLeagueElements([]);
});

function requireSelectedLeague(action) {
  const leagueID = selectedLeagues[0];
  if (!leagueID) {
    showToast(`Select a league before ${action}.`, "error");
  }
  return leagueID;
}

onClick("submit-league-info", async () => {
  const leagueID = requireSelectedLeague("loading standings");
  if (leagueID) {
    await leagueStandings(leagueID);
  }
});

function roundLabelFor(leagueID, roundNumber) {
  return Number(leagueID) !== 2 ? `Regular Season - ${roundNumber}` : `League Stage - ${roundNumber}`;
}

onClick("get-matches-by-round", async (button) => {
  const leagueID = requireSelectedLeague("loading a round");
  const roundNumber = leagueID && requireInput("roundnr", "Enter a round number first.");
  if (!leagueID || !roundNumber) {
    return;
  }

  const matches = await runAction(button, {
    label: `Round ${roundNumber} (league ${leagueID})`,
    url: `/api/get-matches-by-round?leagueID=${leagueID}&roundNo=${encodeURIComponent(roundNumber)}`,
    summarize: (data) => `${data.length} match(es).`,
    toastSuccess: false,
  });
  if (!Array.isArray(matches) || matches.length === 0) {
    if (matches) {
      showToast(`No matches found for round ${roundNumber}.`, "error");
    }
    return;
  }

  matchList(matches, true);
  addText(matches);
  buildResults(matches);
});

onClick("refetch-round", async (button) => {
  const leagueID = requireSelectedLeague("refetching a round");
  const roundNumber = leagueID && requireInput("roundnr", "Enter a round number first.");
  if (!leagueID || !roundNumber) {
    return;
  }

  const season = getStoredSeason(leagueID) || CURRENT_SEASON;
  const roundLabel = roundLabelFor(leagueID, roundNumber);
  await runAction(button, {
    label: `Refetch round ${roundNumber} (league ${leagueID}, ${season})`,
    url: `/api/refetch-round?leagueID=${leagueID}&season=${season}&round=${encodeURIComponent(roundLabel)}`,
    confirmText: `Refetch "${roundLabel}" for league ${leagueID}, season ${season} from the API?`,
    summarize: (data) => `Saved ${data.savedCount}/${data.requested} matches.`,
  });
});


// ---------- Data sync ----------

onClick("update-leagues", (button) => runAction(button, {
  label: "Update leagues",
  url: "/api/update-leagues",
  summarize: (data) => `Updated ${data.updatedSeasons} seasons across ${data.updatedLeagues} leagues (season ${data.season} or newer).`,
}));

onClick("import-and-update-matches", (button) => runAction(button, {
  label: "Import + update matches",
  url: "/api/import-and-update-matches",
  confirmText: "Update all leagues and fetch every missing finished match? This can take a while.",
  summarize: (data) => `Imported ${data.leagueUpdate.updatedLeagues} leagues and saved ${data.hydration.savedCount}/${data.missingMatches} match files.`,
}));

onClick("update-league-all-seasons", (button) => {
  const leagueID = requireSelectedLeague("updating all seasons");
  if (!leagueID) {
    return null;
  }
  return runAction(button, {
    label: `Update league ${leagueID} (all seasons)`,
    url: `/api/update-league-all-seasons?leagueID=${leagueID}`,
    summarize: (data) => `Updated ${data.updatedSeasons}/${data.totalSeasons} seasons for ${data.leagueName || `league ${leagueID}`}.`,
  });
});

onClick("import-missing-league-seasons", async (button) => {
  const filter = selectedLeagues.length > 0 ? `&leagueID=${selectedLeagues.join(",")}` : "";
  const preview = await runAction(button, {
    label: "Missing league seasons",
    url: `/api/import-missing-league-seasons?dryRun=1${filter}`,
    summarize: (data) => `${data.missingSeasons} season(s) without a fixtures file.`,
    toastSuccess: false,
  });
  if (!preview || preview.missingSeasons === 0) {
    if (preview) {
      showToast("No missing league seasons.");
    }
    return null;
  }

  const minutes = Math.ceil((preview.missingSeasons * 3) / 60);
  return runAction(button, {
    label: "Import missing seasons",
    url: `/api/import-missing-league-seasons?${filter.slice(1)}`,
    confirmText: `Fetch ${preview.missingSeasons} missing season(s) across ${preview.leagues.length} league(s) (${preview.leagues.join(", ")})? One API request each, roughly ${minutes} min.`,
    summarize: (data) => `Imported ${data.imported}/${data.requested} seasons (${data.fixtures} fixtures), ${data.empty.length} empty, ${data.failed.length} failed.`,
  });
});

onClick("reload-runtime-cache", (button) => runAction(button, {
  label: "Reload runtime cache",
  url: "/api/reload-runtime-cache",
  summarize: (data) => `${data.players} players, ${data.teams} teams, ${data.leagues} leagues, ${data.matches} matches.`,
}));

onClick("missing-matches", async (button) => {
  if (selectedLeagues.length === 0) {
    showToast("Select one or more leagues first.", "error");
    return;
  }
  const matches = await runAction(button, {
    label: "Missing match details",
    url: `/api/missing-matches?leagueID=${selectedLeagues.join(",")}`,
    summarize: (data) => `${data.length} finished match(es) without details.`,
  });
  if (Array.isArray(matches) && matches.length > 0) {
    matchList(matches, true);
  }
});

onClick("test-standings", (button) => {
  const leagueID = requireSelectedLeague("fetching standings");
  if (!leagueID) {
    return null;
  }
  const season = getStoredSeason(leagueID) || CURRENT_SEASON;
  return runAction(button, {
    label: `Fetch + save standings (league ${leagueID}, ${season})`,
    url: `/api/test-standings?leagueID=${leagueID}&season=${season}`,
    summarize: (data) => `Saved ${data.standings?.length ?? 0} standings group(s).`,
  });
});

// ---------- Match info ----------

onClick("grab-match-info", async (button) => {
  const matchIDs = requireInput("matchIDs", "Enter one or more match IDs first.");
  if (!matchIDs) {
    return;
  }

  const result = await runAction(button, {
    label: `Grab match info ${matchIDs}`,
    url: `/api/grab-match-info?matchIDs=${encodeURIComponent(matchIDs)}&includeMatches=1`,
    summarize: (data) => {
      const remaining = data.limits
        ? ` · ${data.limits.dailyRemaining} requests left today, ${data.limits.perMinuteRemaining} this minute`
        : "";
      return `Grabbed ${data.savedCount}/${data.requested} matches${remaining}.`;
    },
  });

  const matches = Array.isArray(result?.match) ? result.match : result?.matches;
  try {
    if (Array.isArray(matches) && matches.length > 0) {
      oneFixture(matches);
      addMatchStats(matches[0]);
    }
  } catch (error) {
    console.error("Could not render grabbed match:", error);
  }
});

// ---------- Players & teams ----------

function playerAction(id, { label, path, summarize }) {
  onClick(id, (button) => {
    const playerID = requireInput("playerID", "Enter a player ID first.");
    if (!playerID) {
      return null;
    }
    return runAction(button, {
      label: `${label} ${playerID}`,
      url: `/api/${path}?playerID=${encodeURIComponent(playerID)}`,
      summarize,
    });
  });
}

function teamAction(id, { label, path, summarize, onResult }) {
  onClick(id, async (button) => {
    const teamID = requireInput("teamID", "Enter a team ID first.");
    if (!teamID) {
      return;
    }
    const data = await runAction(button, {
      label: `${label} ${teamID}`,
      url: `/api/${path}?teamID=${encodeURIComponent(teamID)}`,
      summarize,
    });
    if (data && onResult) {
      onResult(data);
    }
  });
}

playerAction("get-player-profile", {
  label: "Player info",
  path: "get-player-profile",
  summarize: (data) => `Updated Player table for ${data.player?.name || "player"}.`,
});

playerAction("get-teams-by-player", {
  label: "Player teams",
  path: "get-teams-by-player",
  summarize: () => "Fetched (details in log).",
});

playerAction("get-transfers-by-player", {
  label: "Player transfers",
  path: "get-transfers-by-player",
  summarize: (data) => `Saved ${data.saved ?? 0} transfer row(s).`,
});

playerAction("refetch-player", {
  label: "Refetch player",
  path: "refetch-player",
  summarize: (data) => `Profile saved, ${data.transfersSaved ?? 0} transfer row(s).`,
});

teamAction("getSquads", {
  label: "Squad",
  path: "get-squads",
  summarize: () => "Fetched squad.",
  onResult: (data) => addSquad(data.squads),
});

teamAction("get-transfers-by-team", {
  label: "Team transfers",
  path: "get-transfers-by-team",
  summarize: () => "Fetched (details in log).",
});

teamAction("refetch-team", {
  label: "Refetch team",
  path: "refetch-team",
  summarize: (data) => `Saved ${data.savedCount ?? 0}/${data.requested ?? 0}${data.failed?.length ? `, ${data.failed.length} failed` : ""}.`,
});

teamAction("team-elo", {
  label: "Team Elo",
  path: "team-elo",
  summarize: ({ elo }) => {
    const parts = ["club", "nt"]
      .filter((scope) => elo?.[scope])
      .map((scope) => `${scope}: ${Math.round(elo[scope].elo)} (${elo[scope].matchesPlayed} matches)`);
    return parts.length > 0 ? parts.join(" · ") : "No Elo rating.";
  },
});

onClick("get-player-goal-list", () => {
  playerGoalList({ big: false, enableStatFilters: false });
});

// ---------- Elo ----------

onClick("backfill-elo", (button) => {
  const scope = document.getElementById("elo-backfill-scope").value;
  const dryRun = document.getElementById("elo-backfill-dry-run").checked;
  const scopeLabel = scope || "all";
  return runAction(button, {
    label: `Elo backfill (${scopeLabel}${dryRun ? ", dry run" : ""})`,
    url: "/api/backfill-elo",
    method: "POST",
    body: { scope, dryRun },
    confirmText: dryRun ? undefined : `Replay Elo from scratch for scope "${scopeLabel}"? This rewrites the Elo tables.`,
    summarize: () => (dryRun ? "Dry run finished (details in log)." : "Elo replayed (details in log)."),
  });
});

onClick("show-elo-rankings", async (button) => {
  const scope = document.getElementById("elo-rankings-scope").value;
  const limit = Number(document.getElementById("elo-rankings-limit").value) || 50;
  const data = await runAction(button, {
    label: `Elo rankings (${scope})`,
    url: `/api/elo-rankings?scope=${scope}&limit=${limit}`,
    summarize: (result) => `${result.rankings.length} team(s).`,
    toastSuccess: false,
  });
  if (!data) {
    return;
  }

  const tbody = document.querySelector("#elo-rankings-table tbody");
  tbody.replaceChildren(...data.rankings.map((row, index) => {
    const tr = document.createElement("tr");
    for (const value of [index + 1, row.name || "?", row.team_id, Math.round(Number(row.elo)), row.matches_played]) {
      const td = document.createElement("td");
      td.textContent = String(value ?? "");
      tr.append(td);
    }
    return tr;
  }));
  createDataTable(document.getElementById("elo-rankings-table"), { noun: "teams" }).reload();
  document.getElementById("elo-rankings-caption").textContent = `${scope === "nt" ? "National teams" : "Clubs"} · top ${data.rankings.length}`;
  const panel = document.getElementById("elo-rankings-panel");
  panel.hidden = false;
  panel.scrollIntoView({ block: "nearest", behavior: "smooth" });
});

// ---------- Data sync: bulk jobs ----------

onClick("update-squads", (button) => runAction(button, {
  label: "Squads (teams due)",
  url: "/api/update-squads",
  confirmText: "Fetch squads for every team due an update? 10s between calls, this can take a while.",
  summarize: (data) => `Processed ${data.teamsProcessed} team(s), saved ${data.totalSaved} squad(s).`,
}));

onClick("get-transfers", (button) => runAction(button, {
  label: "Transfers (clubs due)",
  url: "/api/get-transfers",
  confirmText: "Fetch transfers for every club due an update? 10s between calls, this can take a while.",
  summarize: (data) => `Processed ${data.teamsProcessed} club(s), saved ${data.totalSaved} transfer row(s).`,
}));

onClick("get-all-clubs", (button) => runAction(button, {
  label: "Insert all clubs",
  url: "/api/insert-all-clubs-to-db",
  confirmText: "Insert every club found in matches into the Team table?",
  summarize: () => "Done (details in log).",
}));

onClick("insert-all-players", (button) => runAction(button, {
  label: "Insert all players",
  url: "/api/insert-all-players",
  confirmText: "Insert all players from files into the DB?",
  summarize: () => "Done (details in log).",
}));

onClick("update-player-profiles-from-files", (button) => runAction(button, {
  label: "Update player profiles from files",
  url: "/api/update-player-profiles-from-files",
  confirmText: "Update player profile fields from the player files?",
  summarize: (data) => data.message || "Done.",
}));

// ---------- Results area ----------

onClick("clear-results", () => {
  for (const id of ["fixtures-info", "results-text", "standings", "standings-text", "one-fixture", "selected-matches"]) {
    const element = document.getElementById(id);
    if (element) {
      element.innerHTML = "";
    }
  }
  document.getElementById("elo-rankings-panel").hidden = true;
});

onClick("copy-for-blog", () => {
  copyToClipboard("league-stuff");
});

// ---------- Graphics ----------

onClick("copy-text", () => {
  copyText("generated-text");
});

function redrawBaseImage() {
  make_base(
    document.getElementById("textOnPic").value,
    document.getElementById("breaking-official").value,
  );
}

document.getElementById("textOnPic").onkeyup = redrawBaseImage;
document.getElementById("breaking-official").onkeyup = redrawBaseImage;

onClick("add-breaking", (button) => {
  document.getElementById("breaking-official").value = button.textContent;
  redrawBaseImage();
});

onClick("happy-bday", () => {
  document.getElementById("breaking-official").value = "🎉HAPPY BIRTHDAY🎂";
  redrawBaseImage();
});

document.getElementById("pasteArea").onpaste = function (event) {
  const items = [...(event.clipboardData?.items || [])];
  const imageItem = items.find((item) => item.type.startsWith("image"));
  if (!imageItem) {
    showToast("No image found on the clipboard.", "error");
    return;
  }

  event.preventDefault();
  drawPastedImage(imageItem.getAsFile(), Boolean(document.getElementById("breaking-official").value));
};

onClick("copy-match-stats", () => matchStatsToCanvas());
onClick("copy-standings", () => standingsToCanvas());
onClick("copy-matches", () => matchesToCanvas("match-list"));
onClick("copy-selected", () => matchesToCanvas("selected-matches"));
onClick("copy-player-list", () => playerListToCanvas());
onClick("download-image", () => download());
