// Team list extras: the "Stats" panel that shows/hides column pairs, and
// revealing the table. Sorting and filtering are handled by the shared table
// system (components/table, enabled by data-dt on the table).
import { adjustColspan, showColumn, hideColumn, revealPageRectangle } from "../common-functions.js";

const tableName = "team-list-table";
const teamStatFilterButtons = document.querySelectorAll(".team-stat-filter-btn");
// Bumped when a default-visible column is added, so saved selections pick it up.
const teamStatFiltersStorageKey = "teams.activeStatFilters.v2";
const defaultVisibleTeamStats = [
  "form",
  "played",
  "elo",
  "avgRating",
  "winPercentage",
  "goals",
  "xG",
  "corners",
  "shotsOnGoal",
  "fouls",
  "possession",
];

function saveActiveTeamStats() {
  try {
    const activeStats = Array.from(teamStatFilterButtons)
      .filter((button) => button.classList.contains("active"))
      .map((button) => button.dataset.stat)
      .filter(Boolean);

    window.localStorage.setItem(teamStatFiltersStorageKey, JSON.stringify(activeStats));
  } catch (error) {
    console.error("Unable to save team stat filters", error);
  }
}

function restoreActiveTeamStats() {
  try {
    const savedValue = window.localStorage.getItem(teamStatFiltersStorageKey);
    const savedStats = savedValue ? JSON.parse(savedValue) : null;
    const activeStats = Array.isArray(savedStats) && savedStats.length
      ? new Set(savedStats)
      : new Set(defaultVisibleTeamStats);

    teamStatFilterButtons.forEach((button) => {
      button.classList.toggle("active", activeStats.has(button.dataset.stat));
    });

    saveActiveTeamStats();
  } catch (error) {
    console.error("Unable to restore team stat filters", error);
  }
}

// Shows only the stat columns switched on in the side panel.
function updateTableVisibility(table) {
  const stats = new Set(Array.from(table.querySelectorAll("th[data-stat]")).map((header) => header.dataset.stat));
  stats.forEach((stat) => {
    const button = document.querySelector(`.team-stat-filter-btn[data-stat="${stat}"]`);
    if (!button) {
      return;
    }

    if (button.classList.contains("active")) {
      showColumn(stat, tableName);
    } else {
      hideColumn(stat, tableName);
    }
  });

  table._tablePagination?.refresh({ resetPage: true });
}

export function createTeamsTable(response, onlyTotal, big) {
  const table = document.getElementById(tableName);
  if (!table?.tBodies[0]) {
    console.error("Table or table body not found! Ensure #team-list-table has a <tbody> element.");
    return;
  }

  adjustColspan(table.rows?.[0]?.cells?.[0] || null, 1);

  if (big && teamStatFilterButtons.length > 0) {
    const statsFilterSide = document.getElementById("team-stats-filter-side");
    if (statsFilterSide) {
      statsFilterSide.style.display = "none";
    }

    restoreActiveTeamStats();
    teamStatFilterButtons.forEach((button) => {
      button.addEventListener("click", () => {
        button.classList.toggle("active");
        saveActiveTeamStats();
        updateTableVisibility(table);
      });
    });
    updateTableVisibility(table);
  }

  table.style.visibility = "visible";
  if (table.parentElement) {
    table.parentElement.style.visibility = "visible";
  }
  revealPageRectangle();
}
