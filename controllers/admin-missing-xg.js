// Admin page: the "matches missing xG" table and the single-match FotMob link form.
import { createDataTable } from "../components/table/data-table.js";
import { CURRENT_SEASON } from "../shared/defaults.js";
import { showToast, selectedLeagues, paginateTable } from "../common-functions.js";
import { SKIP_ACTIVITY_LOG, logActivity } from "./admin-actions.js";
import { setActiveLeague } from "./admin-leagues.js";

function formatMissingXgDate(value) {
  if (!value) {
    return "";
  }

  const raw = String(value);
  if (/^\d{4}-\d{2}-\d{2}/.test(raw)) {
    return raw.slice(0, 10);
  }

  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return raw;
  }

  return date.toISOString().slice(0, 10);
}

function formatXgValue(value) {
  if (value === null || value === undefined || value === "") {
    return "–";
  }

  const numeric = Number(value);
  return Number.isFinite(numeric) ? numeric.toFixed(2) : String(value);
}

const MISSING_XG_MAX_SELECTION = 20;
const MISSING_XG_MAX_AGE_MONTHS = 6;
let hideOldMissingXg = false;

// Shared sort/filter UI (components/table). The league and age filters above the
// table stay page-owned: they mark rows with data-admin-hidden, which the table
// leaves out of its rows and counts.
// Paged, because the list can hold 10k+ rows and laying them all out froze the
// tab for several seconds. Rows on other pages are display:none, so they cost
// no layout; the data table refreshes the pager after every sort/filter.
const MISSING_XG_PAGE_SIZE = 50;

function missingXgDataTable() {
  const table = document.getElementById("missing-xg-table");
  if (!table._tablePagination) {
    paginateTable(table, {
      pageSize: MISSING_XG_PAGE_SIZE,
      isRowEligible: (row) => row.dataset.adminHidden !== "1" && !row.hasAttribute("data-dt-skip"),
    });
  }
  return createDataTable(table, {
    noun: "matches",
    liveValues: true,
    isRowIncluded: (row) => row.dataset.adminHidden !== "1",
  });
}

function missingXgCutoffDate() {
  const cutoff = new Date();
  cutoff.setMonth(cutoff.getMonth() - MISSING_XG_MAX_AGE_MONTHS);
  return cutoff;
}

function isMissingXgOlderThanCutoff(value, cutoff = missingXgCutoffDate()) {
  const date = new Date(value);
  return !Number.isNaN(date.getTime()) && date < cutoff;
}

function setMissingXgStatus(cell, text, kind) {
  cell.textContent = text;
  cell.className = `missing-xg-status${kind ? ` is-${kind}` : ""}`;
}

function getMissingXgCheckboxes() {
  return [...document.querySelectorAll("#missing-xg-table tbody input[type='checkbox'][data-match-id]")]
    .filter((checkbox) => !checkbox.closest("tr")?.hidden);
}

function getSelectedMissingXgIds() {
  return getMissingXgCheckboxes()
    .filter((checkbox) => checkbox.checked && !checkbox.disabled)
    .map((checkbox) => checkbox.dataset.matchId);
}

function getVisuallySelectedLeagueIds() {
  return [...document.querySelectorAll("#league-list .admin-league-to-select.selected-league")]
    .map((element) => Number(element.id.replace("img-", "")))
    .filter((leagueID) => Number.isFinite(leagueID) && leagueID > 0);
}

function syncMissingXgLeagueSelection(leagueIds) {
  const ids = [...new Set(
    (Array.isArray(leagueIds) ? leagueIds : [])
      .map((leagueID) => Number(leagueID))
      .filter((leagueID) => Number.isFinite(leagueID) && leagueID > 0),
  )];
  const selected = new Set(ids);

  document.querySelectorAll("#league-list .admin-league-to-select").forEach((element) => {
    const leagueID = Number(element.id.replace("img-", ""));
    element.classList.toggle("selected-league", selected.has(leagueID));
  });

  selectedLeagues.length = 0;
  selectedLeagues.push(...ids);
  setActiveLeague(selectedLeagues[0] ?? null);
}

// reloadRows: the table body was just rebuilt, so the data table re-reads it
// (one pass that also applies these filters, instead of a reload plus an update).
export function applyMissingXgFilters({ reloadRows = false } = {}) {
  const tbody = document.querySelector("#missing-xg-table tbody");
  const countEl = document.getElementById("missing-xg-count");
  const hideOldButton = document.getElementById("missing-xg-hide-old");
  if (!tbody) {
    return;
  }

  const cutoff = missingXgCutoffDate();
  const selectedLeagueIds = new Set(getVisuallySelectedLeagueIds());
  const rows = [...tbody.querySelectorAll("tr[data-match-id]")];
  let visibleCount = 0;

  for (const row of rows) {
    const hideByAge = hideOldMissingXg && isMissingXgOlderThanCutoff(row.dataset.fixtureDate, cutoff);
    const hideByLeague = !selectedLeagueIds.has(Number(row.dataset.leagueId));
    const hide = hideByAge || hideByLeague;
    row.dataset.adminHidden = hide ? "1" : "";
    if (hide) {
      const checkbox = row.querySelector("input[type='checkbox'][data-match-id]");
      if (checkbox && !checkbox.disabled) {
        checkbox.checked = false;
      }
    } else {
      visibleCount += 1;
    }
  }

  if (reloadRows) {
    missingXgDataTable().reload();
  } else {
    missingXgDataTable().update();
  }

  if (countEl) {
    countEl.textContent = visibleCount === rows.length
      ? `(${rows.length})`
      : `(${visibleCount} of ${rows.length})`;
  }

  if (hideOldButton) {
    hideOldButton.textContent = hideOldMissingXg
      ? "Show older than 6 months"
      : "Hide older than 6 months";
  }

  updateMissingXgSelectionUi();
}

function updateMissingXgSelectionUi() {
  const selectedCount = getSelectedMissingXgIds().length;
  const refetchSelectedButton = document.getElementById("missing-xg-refetch-selected");
  const fetchXgSelectedButton = document.getElementById("missing-xg-fetch-xg-selected");
  const hint = document.getElementById("missing-xg-selection-hint");

  if (refetchSelectedButton) {
    refetchSelectedButton.textContent = `Refetch selected (${selectedCount})`;
    refetchSelectedButton.disabled = selectedCount === 0;
  }

  if (fetchXgSelectedButton) {
    fetchXgSelectedButton.textContent = `Fetch xG selected (${selectedCount})`;
    fetchXgSelectedButton.disabled = selectedCount === 0;
  }

  if (hint) {
    hint.textContent = selectedCount >= MISSING_XG_MAX_SELECTION
      ? `${MISSING_XG_MAX_SELECTION} selected (max)`
      : `${selectedCount} selected · max ${MISSING_XG_MAX_SELECTION}`;
  }
}

function markMissingXgRowComplete(row, homeXg, awayXg) {
  const statusCell = row?.querySelector(".missing-xg-status");
  const refetchButton = row?.querySelector("button[data-action='refetch']");
  const saveButton = row?.querySelector("button[data-action='save-xg']");
  const checkbox = row?.querySelector("input[type='checkbox'][data-match-id]");
  const homeInput = row?.querySelector("input[data-side='home']");
  const awayInput = row?.querySelector("input[data-side='away']");

  if (statusCell) {
    setMissingXgStatus(
      statusCell,
      `Saved · xG ${formatXgValue(homeXg)}–${formatXgValue(awayXg)}`,
      "success",
    );
  }
  if (refetchButton) {
    refetchButton.textContent = "Done";
    refetchButton.disabled = true;
  }
  const fetchButton = row?.querySelector("button[data-action='fetch-xg']");
  if (fetchButton) {
    fetchButton.disabled = true;
  }
  if (saveButton) {
    saveButton.disabled = true;
  }
  if (checkbox) {
    checkbox.checked = false;
    checkbox.disabled = true;
  }
  if (homeInput) {
    homeInput.value = formatXgValue(homeXg);
    homeInput.disabled = true;
  }
  if (awayInput) {
    awayInput.value = formatXgValue(awayXg);
    awayInput.disabled = true;
  }
}

async function saveManualMissingXg(row, matchId) {
  const homeInput = row?.querySelector("input[data-side='home']");
  const awayInput = row?.querySelector("input[data-side='away']");
  const homeXg = homeInput?.value;
  const awayXg = awayInput?.value;

  const response = await fetch("/api/set-match-xg", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ matchID: matchId, homeXg, awayXg }),
  });
  const result = await response.json();

  if (!response.ok || result.success === false) {
    throw new Error(result.message || "Failed to save xG.");
  }

  markMissingXgRowComplete(row, result.home, result.away);
  return result;
}

function applyExternalXgResult(row, result) {
  const statusCell = row?.querySelector(".missing-xg-status");
  const refetchButton = row?.querySelector("button[data-action='refetch']");
  const fetchButton = row?.querySelector("button[data-action='fetch-xg']");
  const saveButton = row?.querySelector("button[data-action='save-xg']");
  const homeInput = row?.querySelector("input[data-side='home']");
  const awayInput = row?.querySelector("input[data-side='away']");

  if (fetchButton) {
    fetchButton.disabled = false;
  }
  if (saveButton && saveButton.textContent !== "Done") {
    saveButton.disabled = false;
  }
  if (refetchButton && refetchButton.textContent !== "Done") {
    refetchButton.disabled = false;
  }

  if (!result?.ok) {
    if (statusCell) {
      setMissingXgStatus(statusCell, result?.error || "No xG found", "warn");
    }
    return { found: false };
  }

  if (homeInput) {
    homeInput.value = formatXgValue(result.home);
  }
  if (awayInput) {
    awayInput.value = formatXgValue(result.away);
  }
  if (statusCell) {
    setMissingXgStatus(
      statusCell,
      result.fotmobSaved
        ? `FotMob xG saved · ${formatXgValue(result.home)}–${formatXgValue(result.away)}`
        : `FotMob ${formatXgValue(result.home)}–${formatXgValue(result.away)} · review & Save`,
      "success",
    );
  }
  if (result.fotmobSaved) {
    const checkbox = row?.querySelector("input[type='checkbox'][data-match-id]");
    if (checkbox) {
      checkbox.checked = false;
      checkbox.disabled = true;
    }
    if (fetchButton) {
      fetchButton.disabled = true;
    }
  }
  return { found: true };
}

async function fetchExternalXgMatches(matchIds, fotmobID = "", { skipActivityLog = false } = {}) {
  const ids = [...new Set((matchIds || []).map(String).filter(Boolean))].slice(0, MISSING_XG_MAX_SELECTION);
  if (ids.length === 0) {
    throw new Error("Select at least one match.");
  }

  const response = await fetch("/api/fetch-xg", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(fotmobID ? { matchIDs: ids, fotmobID } : { matchIDs: ids }),
    [SKIP_ACTIVITY_LOG]: skipActivityLog,
  });
  const result = await response.json();

  if (!response.ok || result.success === false) {
    throw new Error(result.message || "Failed to fetch xG.");
  }

  return result;
}

function applyMissingXgGrabResult(row, result, matchId) {
  const statusCell = row?.querySelector(".missing-xg-status");
  const refetchButton = row?.querySelector("button[data-action='refetch']");
  const fetchButton = row?.querySelector("button[data-action='fetch-xg']");
  const saveButton = row?.querySelector("button[data-action='save-xg']");
  if (!statusCell) {
    return { saved: false, hasXg: false };
  }

  const savedIds = new Set((result.saved || []).map(String));
  const failed = (result.failed || []).find((entry) => String(entry.fixtureID) === String(matchId));
  const saved = savedIds.has(String(matchId));
  const xgInfo = Array.isArray(result.xg)
    ? result.xg.find((entry) => Number(entry.matchId) === Number(matchId))
    : null;
  const hasXg = Boolean(xgInfo?.hasXg);

  if (!saved) {
    setMissingXgStatus(statusCell, `Failed (${failed?.error || "not saved"})`, "error");
    if (refetchButton) {
      refetchButton.disabled = false;
    }
    if (saveButton) {
      saveButton.disabled = false;
    }
    if (fetchButton) {
      fetchButton.disabled = false;
    }
    return { saved: false, hasXg: false };
  }

  if (hasXg) {
    markMissingXgRowComplete(row, xgInfo.home, xgInfo.away);
    return { saved: true, hasXg: true };
  }

  setMissingXgStatus(statusCell, "Saved · still no xG", "warn");
  if (refetchButton) {
    refetchButton.disabled = false;
  }
  if (saveButton) {
    saveButton.disabled = false;
  }
  if (fetchButton) {
    fetchButton.disabled = false;
  }
  return { saved: true, hasXg: false };
}

async function refetchMissingXgMatches(matchIds) {
  const ids = [...new Set((matchIds || []).map(String).filter(Boolean))].slice(0, MISSING_XG_MAX_SELECTION);
  if (ids.length === 0) {
    throw new Error("Select at least one match.");
  }

  const response = await fetch(
    `/api/grab-match-info?matchIDs=${encodeURIComponent(ids.join(","))}&includeMatches=1`,
  );
  const result = await response.json();

  if (!response.ok && Number(result.savedCount || 0) === 0) {
    throw new Error(result.message || "Failed to refetch matches.");
  }

  return result;
}

function renderMissingXgMatches(matches) {
  const panel = document.getElementById("missing-xg-panel");
  const countEl = document.getElementById("missing-xg-count");
  const tbody = document.querySelector("#missing-xg-table tbody");
  if (!panel || !tbody) {
    return;
  }

  tbody.innerHTML = "";
  // Set the table up while the body is empty, so the rows are read only once (by reload below).
  missingXgDataTable();
  const rows = Array.isArray(matches) ? matches : [];
  countEl.textContent = `(${rows.length})`;
  panel.hidden = false;

  if (rows.length === 0) {
    const emptyRow = document.createElement("tr");
    emptyRow.setAttribute("data-dt-skip", "");
    emptyRow.innerHTML = `<td colspan="10">No finished current-season matches are missing xG.</td>`;
    tbody.append(emptyRow);
    missingXgDataTable().reload();
    updateMissingXgSelectionUi();
    return;
  }

  for (const match of rows) {
    const matchId = Number(match.fixtureId);
    const tr = document.createElement("tr");
    tr.dataset.matchId = String(matchId);
    const fixtureDate = new Date(match.fixtureDate);
    tr.dataset.fixtureDate = Number.isNaN(fixtureDate.getTime()) ? "" : fixtureDate.toISOString();
    tr.dataset.leagueId = String(Number(match.leagueId) || "");

    const selectTd = document.createElement("td");
    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.dataset.matchId = String(matchId);
    checkbox.setAttribute("aria-label", `Select match ${matchId}`);
    selectTd.append(checkbox);

    const dateTd = document.createElement("td");
    dateTd.textContent = formatMissingXgDate(match.fixtureDate);
    dateTd.dataset.v = tr.dataset.fixtureDate;

    const leagueTd = document.createElement("td");
    leagueTd.textContent = match.leagueName || match.leagueId || "";
    leagueTd.title = match.leagueRound || "";

    const matchTd = document.createElement("td");
    matchTd.textContent = `${match.homeTeamName} – ${match.awayTeamName}`;

    const scoreTd = document.createElement("td");
    scoreTd.textContent = `${match.homeGoals ?? ""}–${match.awayGoals ?? ""}`;
    scoreTd.style.textAlign = "center";

    const homeXgTd = document.createElement("td");
    const homeXgInput = document.createElement("input");
    homeXgInput.type = "number";
    homeXgInput.min = "0";
    homeXgInput.max = "20";
    homeXgInput.step = "0.01";
    homeXgInput.className = "missing-xg-input";
    homeXgInput.dataset.side = "home";
    homeXgInput.setAttribute("aria-label", `Home xG for match ${matchId}`);
    homeXgTd.append(homeXgInput);

    const awayXgTd = document.createElement("td");
    const awayXgInput = document.createElement("input");
    awayXgInput.type = "number";
    awayXgInput.min = "0";
    awayXgInput.max = "20";
    awayXgInput.step = "0.01";
    awayXgInput.className = "missing-xg-input";
    awayXgInput.dataset.side = "away";
    awayXgInput.setAttribute("aria-label", `Away xG for match ${matchId}`);
    awayXgTd.append(awayXgInput);

    const fotmobTd = document.createElement("td");
    const fotmobInput = document.createElement("input");
    fotmobInput.type = "text";
    fotmobInput.className = "missing-xg-fotmob-input";
    fotmobInput.dataset.role = "fotmob-id";
    fotmobInput.placeholder = "auto";
    fotmobInput.setAttribute("aria-label", `FotMob match URL or ID for match ${matchId}`);
    fotmobTd.append(fotmobInput);

    const actionTd = document.createElement("td");
    actionTd.className = "missing-xg-actions";
    const refetchButton = document.createElement("button");
    refetchButton.type = "button";
    refetchButton.textContent = "Refetch";
    refetchButton.dataset.matchId = String(matchId);
    refetchButton.dataset.action = "refetch";
    const saveButton = document.createElement("button");
    saveButton.type = "button";
    saveButton.textContent = "Save xG";
    saveButton.dataset.matchId = String(matchId);
    saveButton.dataset.action = "save-xg";
    const fetchButton = document.createElement("button");
    fetchButton.type = "button";
    fetchButton.textContent = "Fetch xG";
    fetchButton.dataset.matchId = String(matchId);
    fetchButton.dataset.action = "fetch-xg";
    actionTd.append(refetchButton, fetchButton, saveButton);

    const statusTd = document.createElement("td");
    setMissingXgStatus(
      statusTd,
      match.missingDetails ? "No details yet" : "No xG yet",
    );

    tr.append(selectTd, dateTd, leagueTd, matchTd, scoreTd, homeXgTd, awayXgTd, fotmobTd, actionTd, statusTd);
    tbody.append(tr);
  }

  syncMissingXgLeagueSelection(rows.map((match) => match.leagueId));
  applyMissingXgFilters({ reloadRows: true });
}

const matchesMissingXgButton = document.getElementById("matches-missing-xg");
if (matchesMissingXgButton) {
  matchesMissingXgButton.onclick = async function () {
    matchesMissingXgButton.disabled = true;
    try {
      const response = await fetch(`/api/matches-missing-xg?season=${CURRENT_SEASON}`, { [SKIP_ACTIVITY_LOG]: true });
      const data = await response.json();
      if (!response.ok || data.success === false) {
        logActivity({ label: "Missing xG", ok: false, summary: data.message || "Failed to load.", data });
        showToast(data.message || "Failed to load matches missing xG.", "error");
        return;
      }

      renderMissingXgMatches(data.matches);
      logActivity({ label: "Missing xG", summary: `${data.count} match(es) without xG in season ${data.season}.` });
      showToast(`Found ${data.count} match(es) without xG in season ${data.season}.`, "success");
    } catch (error) {
      console.error("Failed to load matches missing xG:", error);
      logActivity({ label: "Missing xG", ok: false, summary: error.message });
      showToast(error.message || "Failed to load matches missing xG.", "error");
    } finally {
      matchesMissingXgButton.disabled = false;
    }
  };
}

const fotmobLinkButton = document.getElementById("fotmob-link-fetch");
if (fotmobLinkButton) {
  fotmobLinkButton.onclick = async function () {
    const matchId = document.getElementById("fotmob-link-match-id")?.value.trim();
    const fotmobID = document.getElementById("fotmob-link-input")?.value.trim();
    if (!matchId || !fotmobID) {
      showToast("Enter both the match ID and the FotMob match URL or ID.");
      return;
    }

    fotmobLinkButton.disabled = true;
    try {
      const result = await fetchExternalXgMatches([matchId], fotmobID, { skipActivityLog: true });
      const lookup = (result.results || [])[0];
      const label = lookup?.sourceMatch ? ` (${lookup.sourceMatch})` : "";
      logActivity({
        label: `FotMob ${matchId}`,
        ok: Boolean(lookup?.fotmobSaved),
        summary: lookup?.fotmobSaved
          ? `Saved${label}${lookup.ok ? `, xG ${formatXgValue(lookup.home)}–${formatXgValue(lookup.away)}` : ""}`
          : lookup?.error || "Nothing saved.",
        data: result,
      });
      if (!lookup?.fotmobSaved) {
        showToast(lookup?.error || `Nothing saved for match ${matchId}.`);
      } else if (lookup.warning) {
        showToast(`Saved, but ${lookup.warning.toLowerCase()}${label}`);
      } else if (lookup.ok) {
        showToast(`Saved FotMob data for match ${matchId}${label}: xG ${formatXgValue(lookup.home)}–${formatXgValue(lookup.away)}`, "success");
      } else {
        showToast(`Saved FotMob player data for match ${matchId}${label}, but ${lookup.error.toLowerCase()}`);
      }
    } catch (error) {
      console.error("Failed to fetch FotMob by ID:", error);
      logActivity({ label: `FotMob ${matchId}`, ok: false, summary: error.message });
      showToast(error.message || "Failed to fetch FotMob data.", "error");
    } finally {
      fotmobLinkButton.disabled = false;
    }
  };
}

const missingXgTable = document.getElementById("missing-xg-table");
if (missingXgTable) {
  missingXgTable.addEventListener("change", (event) => {
    const checkbox = event.target.closest("input[type='checkbox'][data-match-id]");
    if (!checkbox) {
      return;
    }

    if (checkbox.checked && getSelectedMissingXgIds().length > MISSING_XG_MAX_SELECTION) {
      checkbox.checked = false;
      showToast(`You can select at most ${MISSING_XG_MAX_SELECTION} matches.`);
    }

    updateMissingXgSelectionUi();
  });

  missingXgTable.addEventListener("click", async (event) => {
    const button = event.target.closest("button[data-match-id]");
    if (!button) {
      return;
    }

    const matchId = button.dataset.matchId;
    const row = button.closest("tr");
    const statusCell = row?.querySelector(".missing-xg-status");
    if (!statusCell) {
      return;
    }

    const action = button.dataset.action || "refetch";
    button.disabled = true;
    const statusText = action === "save-xg"
      ? "Saving xG…"
      : action === "fetch-xg"
        ? "Fetching xG…"
        : "Refetching…";
    setMissingXgStatus(statusCell, statusText, "loading");

    try {
      if (action === "save-xg") {
        await saveManualMissingXg(row, matchId);
        showToast(`Saved xG for match ${matchId}.`, "success");
        return;
      }

      if (action === "fetch-xg") {
        const fotmobID = row?.querySelector("input[data-role='fotmob-id']")?.value.trim() || "";
        const result = await fetchExternalXgMatches([matchId], fotmobID);
        const lookup = (result.results || []).find((entry) => String(entry.matchId) === String(matchId));
        applyExternalXgResult(row, lookup);
        if (lookup?.warning) {
          showToast(`${lookup.warning}: ${lookup.sourceMatch || "unknown teams"}`);
        } else if (lookup?.ok) {
          showToast(`Saved FotMob xG for match ${matchId}.`, "success");
        } else {
          showToast(lookup?.error || `No xG found for match ${matchId}.`);
        }
        return;
      }

      const result = await refetchMissingXgMatches([matchId]);
      applyMissingXgGrabResult(row, result, matchId);
    } catch (error) {
      const verb = action === "save-xg" ? "save xG" : action === "fetch-xg" ? "fetch xG" : "refetch";
      console.error(`Failed to ${verb} match ${matchId}:`, error);
      setMissingXgStatus(statusCell, error.message || `${verb} failed`, "error");
      showToast(error.message || `Failed to ${verb} match ${matchId}.`);
      button.disabled = false;
    } finally {
      updateMissingXgSelectionUi();
    }
  });
}

document.getElementById("missing-xg-select-20")?.addEventListener("click", () => {
  const checkboxes = getMissingXgCheckboxes().filter((checkbox) => !checkbox.disabled);
  checkboxes.forEach((checkbox) => {
    checkbox.checked = false;
  });
  // Pick from the page on screen when it has enough rows, so the selection is visible.
  const onPage = checkboxes.filter((checkbox) => checkbox.closest("tr")?.style.display !== "none");
  if (onPage.length >= MISSING_XG_MAX_SELECTION) {
    checkboxes.length = 0;
    checkboxes.push(...onPage);
  }

  for (let i = checkboxes.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [checkboxes[i], checkboxes[j]] = [checkboxes[j], checkboxes[i]];
  }

  checkboxes.slice(0, MISSING_XG_MAX_SELECTION).forEach((checkbox) => {
    checkbox.checked = true;
  });
  updateMissingXgSelectionUi();
});

document.getElementById("missing-xg-clear-selection")?.addEventListener("click", () => {
  getMissingXgCheckboxes().forEach((checkbox) => {
    if (!checkbox.disabled) {
      checkbox.checked = false;
    }
  });
  updateMissingXgSelectionUi();
});

document.getElementById("missing-xg-hide-old")?.addEventListener("click", () => {
  hideOldMissingXg = !hideOldMissingXg;
  applyMissingXgFilters();
});

document.getElementById("missing-xg-refetch-selected")?.addEventListener("click", async (event) => {
  const button = event.currentTarget;
  const ids = getSelectedMissingXgIds();
  if (ids.length === 0) {
    showToast("Select at least one match.");
    return;
  }

  button.disabled = true;
  const rowsById = new Map();
  for (const matchId of ids) {
    const row = document.querySelector(`#missing-xg-table tbody tr[data-match-id="${matchId}"]`);
    rowsById.set(String(matchId), row);
    const statusCell = row?.querySelector(".missing-xg-status");
    const refetchButton = row?.querySelector("button[data-action='refetch']");
    const fetchButton = row?.querySelector("button[data-action='fetch-xg']");
    const saveButton = row?.querySelector("button[data-action='save-xg']");
    if (refetchButton) {
      refetchButton.disabled = true;
    }
    if (fetchButton) {
      fetchButton.disabled = true;
    }
    if (saveButton) {
      saveButton.disabled = true;
    }
    if (statusCell) {
      setMissingXgStatus(statusCell, "Refetching…", "loading");
    }
  }

  try {
    const result = await refetchMissingXgMatches(ids);
    let savedCount = 0;
    let xgCount = 0;
    for (const matchId of ids) {
      const outcome = applyMissingXgGrabResult(rowsById.get(String(matchId)), result, matchId);
      if (outcome.saved) {
        savedCount += 1;
      }
      if (outcome.hasXg) {
        xgCount += 1;
      }
    }
    showToast(`Saved ${savedCount}/${ids.length}. xG on ${xgCount}.`, savedCount > 0 ? "success" : undefined);
  } catch (error) {
    console.error("Failed to refetch selected matches:", error);
    showToast(error.message || "Failed to refetch selected matches.");
    for (const matchId of ids) {
      const row = rowsById.get(String(matchId));
      const statusCell = row?.querySelector(".missing-xg-status");
      const refetchButton = row?.querySelector("button[data-action='refetch']");
      const fetchButton = row?.querySelector("button[data-action='fetch-xg']");
      const saveButton = row?.querySelector("button[data-action='save-xg']");
      if (statusCell) {
        setMissingXgStatus(statusCell, error.message || "Refetch failed", "error");
      }
      if (refetchButton && refetchButton.textContent !== "Done") {
        refetchButton.disabled = false;
      }
      if (fetchButton) {
        fetchButton.disabled = false;
      }
      if (saveButton && refetchButton?.textContent !== "Done") {
        saveButton.disabled = false;
      }
    }
  } finally {
    updateMissingXgSelectionUi();
  }
});

document.getElementById("missing-xg-fetch-xg-selected")?.addEventListener("click", async (event) => {
  const button = event.currentTarget;
  const ids = getSelectedMissingXgIds();
  if (ids.length === 0) {
    showToast("Select at least one match.");
    return;
  }

  button.disabled = true;
  const rowsById = new Map();
  for (const matchId of ids) {
    const row = document.querySelector(`#missing-xg-table tbody tr[data-match-id="${matchId}"]`);
    rowsById.set(String(matchId), row);
    const statusCell = row?.querySelector(".missing-xg-status");
    const fetchButton = row?.querySelector("button[data-action='fetch-xg']");
    if (fetchButton) {
      fetchButton.disabled = true;
    }
    if (statusCell) {
      setMissingXgStatus(statusCell, "Fetching xG…", "loading");
    }
  }
  [...rowsById.values()].find(Boolean)?.scrollIntoView({ block: "center", behavior: "smooth" });
  showToast(`Fetching FotMob xG for ${ids.length} match(es), about ${ids.length * 4}s…`, "success");

  try {
    const result = await fetchExternalXgMatches(ids);
    let foundCount = 0;
    for (const matchId of ids) {
      const lookup = (result.results || []).find((entry) => String(entry.matchId) === String(matchId));
      const outcome = applyExternalXgResult(rowsById.get(String(matchId)), lookup);
      if (outcome.found) {
        foundCount += 1;
      }
    }
    showToast(`Saved FotMob xG for ${foundCount}/${ids.length}.`, foundCount > 0 ? "success" : undefined);
  } catch (error) {
    console.error("Failed to fetch selected xG:", error);
    showToast(error.message || "Failed to fetch selected xG.");
    for (const matchId of ids) {
      const row = rowsById.get(String(matchId));
      const statusCell = row?.querySelector(".missing-xg-status");
      const fetchButton = row?.querySelector("button[data-action='fetch-xg']");
      if (statusCell) {
        setMissingXgStatus(statusCell, error.message || "Fetch failed", "error");
      }
      if (fetchButton) {
        fetchButton.disabled = false;
      }
    }
  } finally {
    updateMissingXgSelectionUi();
  }
});
