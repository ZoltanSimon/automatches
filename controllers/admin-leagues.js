// Admin page: which league is selected and which season each league uses.
import { selectedLeagues } from "../common-functions.js";

const allLeagues = window.allLeagues || [];
const leagueById = new Map(allLeagues.map((league) => [Number(league.id), league]));
const selectedLeagueSeasons = new Map();
const seasonSelect = document.getElementById("league-season-select");
const seasonTarget = document.getElementById("league-season-target");
let activeLeagueID = null;

function getLeagueSeasons(leagueID) {
  const league = leagueById.get(Number(leagueID));
  if (!league) {
    return [];
  }

  const seasons = Array.isArray(league.seasons) && league.seasons.length > 0
    ? league.seasons
    : [league.season];

  return [...new Set(
    seasons
      .map((season) => Number(season))
      .filter((season) => !Number.isNaN(season))
  )].sort((a, b) => b - a);
}

export function getStoredSeason(leagueID) {
  const normalizedLeagueID = Number(leagueID);
  if (!selectedLeagueSeasons.has(normalizedLeagueID)) {
    const [defaultSeason] = getLeagueSeasons(normalizedLeagueID);
    if (defaultSeason) {
      selectedLeagueSeasons.set(normalizedLeagueID, defaultSeason);
    }
  }

  return selectedLeagueSeasons.get(normalizedLeagueID) ?? "";
}

function renderSeasonOptions(leagueID) {
  const normalizedLeagueID = Number(leagueID);
  const league = leagueById.get(normalizedLeagueID);
  const seasons = getLeagueSeasons(normalizedLeagueID);

  seasonSelect.innerHTML = "";

  if (!league || seasons.length === 0) {
    seasonSelect.disabled = true;
    seasonTarget.textContent = "No league selected";

    const emptyOption = document.createElement("option");
    emptyOption.value = "";
    emptyOption.textContent = "Select a league";
    seasonSelect.append(emptyOption);
    return;
  }

  seasonSelect.disabled = false;
  seasonTarget.textContent = league.name;
  const selectedSeason = String(getStoredSeason(normalizedLeagueID));

  for (const season of seasons) {
    const option = document.createElement("option");
    option.value = String(season);
    option.textContent = String(season);
    option.selected = option.value === selectedSeason;
    seasonSelect.append(option);
  }
}

function renderSelectedSummary() {
  const summary = document.getElementById("admin-selected-summary");
  if (!summary) {
    return;
  }

  const names = selectedLeagues.map((leagueID) => leagueById.get(Number(leagueID))?.name || String(leagueID));
  if (names.length === 0) {
    summary.textContent = "None selected";
    return;
  }

  const shown = names.slice(0, 3).join(", ");
  summary.textContent = names.length > 3 ? `${shown} (+${names.length - 3})` : shown;
}

export function setActiveLeague(leagueID) {
  const normalizedLeagueID = Number(leagueID);
  activeLeagueID = leagueID === null || Number.isNaN(normalizedLeagueID) ? null : normalizedLeagueID;
  renderSeasonOptions(activeLeagueID);
  renderSelectedSummary();
}

seasonSelect.addEventListener("change", () => {
  if (activeLeagueID === null) {
    return;
  }

  selectedLeagueSeasons.set(activeLeagueID, Number(seasonSelect.value));
});
