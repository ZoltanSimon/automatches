import { buildTableForTableType, imgs, ctx } from "../instapics.js";
import {
  removeNewlines,
  adjustColspan,
  getPageQueryParams,
  paginateTable,
  DEFAULT_TABLE_PAGE_SIZE,
  TOP_PLAYERS_PAGE_SIZE,
  revealPageRectangle,
} from "../common-functions.js";
import { stripHeaderUi } from "./table/header-cell.js";

// Sorting and filtering are handled by the shared table system
// (components/table, enabled by data-dt on the table). This file keeps the
// player-list extras: column show/hide, pagination and the admin image export.
const tableName = "player-list-table";
const table = document.getElementById(tableName);
const statFilterButtons = document.querySelectorAll(".stat-filter-btn");
const playerStorageKeys = {
  activeStats: "players.activeStatFilters",
  knownStats: "players.knownStatFilters",
};
const pageParam = "ppage";

export function playerGoalList({ big = false, enableStatFilters = false, pageSize } = {}) {
  const hasPlayerStatFilters = enableStatFilters && statFilterButtons.length > 0;
  const tableBody = table.getElementsByTagName("tbody")[0];

  adjustColspan(table.rows[0].cells[0], 1);
  if (!tableBody) {
    console.error("Table body not found! Ensure the table has a <tbody> element.");
    return;
  }

  if (hasPlayerStatFilters) {
    const statsFilterSide = document.getElementById("stats-filter-side");
    if (statsFilterSide) {
      statsFilterSide.style.display = "none";
    }
    restoreActiveStats();
    bindStatFilterButtons();
  }

  paginatePlayerTable({ big, pageSize });
  updateTableVisibility(hasPlayerStatFilters);
  showPlayerTable();
}

function bindStatFilterButtons() {
  statFilterButtons.forEach((button) => {
    button.addEventListener("click", () => {
      button.classList.toggle("active");
      saveActiveStats();
      updateTableVisibility(true);
    });
  });
}

function paginatePlayerTable({ big, pageSize }) {
  const resolvedPageSize = Number(pageSize) > 0
    ? Number(pageSize)
    : (big ? TOP_PLAYERS_PAGE_SIZE : DEFAULT_TABLE_PAGE_SIZE);
  const parsedPage = Number.parseInt(getPageQueryParams().get(pageParam), 10);

  paginateTable(table, {
    pageSize: resolvedPageSize,
    initialPage: big && parsedPage > 0 ? parsedPage : 1,
    pagerHost: table.parentNode,
    onPageChange: big ? persistPlayersPage : null,
  });
}

function showPlayerTable() {
  table.style.visibility = "visible";
  if (table.parentElement) {
    table.parentElement.style.visibility = "visible";
  }
  revealPageRectangle();
}

function persistPlayersPage(page) {
  const urlParams = getPageQueryParams();
  if (page <= 1) {
    urlParams.delete(pageParam);
  } else {
    urlParams.set(pageParam, String(page));
  }

  const nextQuery = urlParams.toString();
  window.history.replaceState({}, "", nextQuery ? `${window.location.pathname}?${nextQuery}` : window.location.pathname);
}

function buttonStats(onlyActive) {
  return Array.from(statFilterButtons)
    .filter((button) => !onlyActive || button.classList.contains("active"))
    .map((button) => button.dataset.stat)
    .filter(Boolean);
}

function saveActiveStats() {
  try {
    window.localStorage.setItem(playerStorageKeys.activeStats, JSON.stringify(buttonStats(true)));
    window.localStorage.setItem(playerStorageKeys.knownStats, JSON.stringify(buttonStats(false)));
  } catch (error) {
    console.error("Unable to save player stat filters", error);
  }
}

function readStoredStatList(storageKey) {
  const savedValue = window.localStorage.getItem(storageKey);
  if (!savedValue) {
    return null;
  }

  const parsed = JSON.parse(savedValue);
  return Array.isArray(parsed) ? parsed : null;
}

function restoreActiveStats() {
  try {
    const savedStats = readStoredStatList(playerStorageKeys.activeStats);
    if (!savedStats?.length) {
      saveActiveStats();
      return;
    }

    const knownStats = readStoredStatList(playerStorageKeys.knownStats) || savedStats;
    const knownStatSet = new Set(knownStats);
    const activeStats = new Set(savedStats);
    statFilterButtons.forEach((button) => {
      const keepHtmlDefault = !knownStatSet.has(button.dataset.stat);
      button.classList.toggle(
        "active",
        keepHtmlDefault ? button.classList.contains("active") : activeStats.has(button.dataset.stat),
      );
    });
    saveActiveStats();
  } catch (error) {
    console.error("Unable to restore player stat filters", error);
  }
}

// Shows only the stat columns switched on in the side panel.
function updateTableVisibility(hasPlayerStatFilters) {
  if (hasPlayerStatFilters) {
    const activeStats = new Set(
      Array.from(document.querySelectorAll(".stat-filter-btn.active")).map((button) => button.dataset.stat),
    );

    document.querySelectorAll(`#${tableName} th[data-stat]`).forEach((header) => {
      const isVisible = activeStats.has(header.dataset.stat);
      document
        .querySelectorAll(`#${tableName} th[data-stat="${header.dataset.stat}"], #${tableName} td[data-stat="${header.dataset.stat}"]`)
        .forEach((cell) => {
          cell.style.display = isVisible ? "" : "none";
        });
    });
  }

  table?._tablePagination?.refresh();
}

export function playerListToCanvas() {
  const images = [];
  const playerListTable = document.getElementById("player-list-table");
  const normalWidth = "70px";

  // The export redraws the table's markup; it expects the plain header labels.
  stripHeaderUi(playerListTable);

  playerListTable.cellPadding = 10;
  styleCanvasHeaderRow(playerListTable.rows[0]);
  removePlayerListColumn(playerListTable, "position");
  removePlayerListColumn(playerListTable, "secondaryPosition");
  placeNationBesidePhoto(playerListTable);
  trimCanvasStatHeaders(playerListTable.rows[0]);

  for (let rowIndex = 1; rowIndex < playerListTable.rows.length; rowIndex += 1) {
    styleCanvasPlayerRow(playerListTable.rows[rowIndex], rowIndex, images, normalWidth);
  }

  buildTableForTableType(removeNewlines(playerListTable.outerHTML), images, 110);
  ctx.fillStyle = "#e63946";
}

function styleCanvasHeaderRow(headerRow) {
  headerRow.style.backgroundColor = "#1D3557";
  headerRow.style.color = "#F1FAEE";
  headerRow.style.fontWeight = "bold";
}

function trimCanvasStatHeaders(headerRow) {
  headerRow.deleteCell(6);
  headerRow.deleteCell(6);
  headerRow.cells[2].innerHTML = "Apps";
  headerRow.cells[3].innerHTML = "Goal";
  headerRow.cells[5].innerHTML = "As.";
  headerRow.cells[6].innerHTML = "Rate";

  for (let cellIndex = 0; cellIndex < headerRow.cells.length; cellIndex += 1) {
    headerRow.cells[cellIndex].style.borderRightColor = "#F1FAEE";
  }
}

function styleCanvasPlayerRow(row, rowIndex, images, normalWidth) {
  images.push({
    img: imgs.players[row.children[0].id],
    imgHeight: 80,
    startX: 133,
    startY: 82 + rowIndex * 80,
  });
  images.push({
    img: imgs.clubs[row.children[1].id],
    imgHeight: 46,
    startX: 183,
    startY: 97 + rowIndex * 80,
  });
  images.push({
    img: imgs.clubs[row.children[3].id],
    imgHeight: 72,
    startX: 514,
    startY: 88 + rowIndex * 80,
  });

  row.style.height = "80px";
  row.children[0].innerHTML = "";
  row.children[0].style.width = "60px";
  row.children[0].style.borderRightStyle = "hidden";
  row.children[1].style.width = "46px";
  row.children[1].innerHTML = "";
  row.children[2].style.width = "260px";
  row.children[3].innerHTML = "";
  row.children[3].style.width = "50px";
  row.children[4].style.width = normalWidth;
  row.children[5].style.width = normalWidth;
  row.children[6].style.width = normalWidth;
  row.children[7].style.width = normalWidth;
  row.deleteCell(8);
  row.deleteCell(8);
  row.deleteCell(-1);
  row.children[5].style.fontWeight = "bold";

  for (let cellIndex = 3; cellIndex < row.children.length; cellIndex += 1) {
    row.children[cellIndex].style.textAlign = "center";
  }
}

function placeNationBesidePhoto(playerListTable) {
  const header = playerListTable.rows[0];
  const nationHeader = header?.querySelector('th[data-stat="nation"]');
  if (nationHeader) {
    nationHeader.remove();
  }

  if (header?.cells[0]) {
    header.cells[0].colSpan = 3;
  }

  for (let rowIndex = 1; rowIndex < playerListTable.rows.length; rowIndex += 1) {
    const row = playerListTable.rows[rowIndex];
    const nationCell = row.querySelector('td[data-stat="nation"]');
    if (nationCell && row.cells[1] !== nationCell) {
      row.insertBefore(nationCell, row.cells[1]);
    }
  }
}

function removePlayerListColumn(playerListTable, stat) {
  const headerRow = playerListTable.rows[0];
  const headerIndex = Array.from(headerRow.cells).findIndex((cell) => cell.dataset.stat === stat);
  if (headerIndex >= 0) {
    headerRow.deleteCell(headerIndex);
  }

  for (let rowIndex = 1; rowIndex < playerListTable.rows.length; rowIndex += 1) {
    const row = playerListTable.rows[rowIndex];
    const cellIndex = Array.from(row.cells).findIndex((cell) => cell.dataset.stat === stat);
    if (cellIndex >= 0) {
      row.deleteCell(cellIndex);
    }
  }
}
