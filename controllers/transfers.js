import {
  addLeagues,
  setupLeagueListToggleButtons,
  getPageQueryParams,
  navigateWithUpdatedQuery,
  normalizeSortDirection,
  encodeCompactStatFilters,
  decodeCompactStatFilters,
  parseColumnIndex,
} from "../common-functions.js";
import { registerStatFilterPopover, clearTableStatFilter } from "../components/stat-filter.js";

const tableId = "player-transfer-table";
const defaultSort = { stat: "date", direction: "desc" };
const queryKeys = { sort: "sort", direction: "dir", filters: "filters", page: "page" };

document.getElementById("player-transfers").style.visibility = "visible";

// Every change of league, sort or filter starts again from page 1. This capture listener runs
// before the league chip's own click handler, which builds the next URL from the current one.
document.addEventListener("click", (event) => {
  if (!event.target.closest(".league-league-to-select")) {
    return;
  }
  const url = new URL(window.location.href);
  if (url.searchParams.has(queryKeys.page)) {
    url.searchParams.delete(queryKeys.page);
    history.replaceState(null, "", url);
  }
}, true);

addLeagues("league");
setupLeagueListToggleButtons();

function navigate(update) {
  navigateWithUpdatedQuery((params) => {
    update(params);
    params.delete(queryKeys.page);
  });
}

function getServerState() {
  const params = getPageQueryParams();
  return {
    sortStat: params.get(queryKeys.sort) || defaultSort.stat,
    sortDirection: normalizeSortDirection(params.get(queryKeys.direction), defaultSort.direction),
    filters: decodeCompactStatFilters(params.get(queryKeys.filters), (filter) => (
      filter.stat && filter.operator
        ? { ...filter, value: filter.min || filter.max, columnIndex: parseColumnIndex(filter.columnIndex) }
        : null
    ), true),
  };
}

// Visual column index of a header cell (the Player header spans three columns).
function headerColumnIndex(header) {
  let index = 0;
  for (const cell of header.parentElement.cells) {
    if (cell === header) {
      return index;
    }
    index += Number(cell.colSpan) || 1;
  }
  return index;
}

const table = document.getElementById(tableId);
const serverState = getServerState();

if (table) {
  registerStatFilterPopover({
    tableId,
    headerSelector: "thead th.sortable[data-stat]",
    serverSide: true,
    initialFilters: serverState.filters,
    getColumnIndex: (header) => headerColumnIndex(header),
    onFilterChange: (filters) => {
      navigate((params) => {
        if (filters.length) {
          params.set(queryKeys.filters, encodeCompactStatFilters(filters, true));
        } else {
          params.delete(queryKeys.filters);
        }
      });
    },
  });

  table.querySelectorAll("thead th.sortable[data-stat]").forEach((header) => {
    header.addEventListener("click", () => {
      const stat = header.dataset.stat;
      const isSame = stat === serverState.sortStat;
      // Dates and fees read best biggest/newest first; names A–Z first.
      const firstDirection = stat === "date" || stat === "fee" ? "desc" : "asc";
      const direction = isSame
        ? (serverState.sortDirection === "desc" ? "asc" : "desc")
        : firstDirection;

      navigate((params) => {
        if (stat === defaultSort.stat && direction === defaultSort.direction) {
          params.delete(queryKeys.sort);
          params.delete(queryKeys.direction);
        } else {
          params.set(queryKeys.sort, stat);
          params.set(queryKeys.direction, direction);
        }
      });
    });
  });
}

document.querySelector('[data-action="clear-transfer-filters"]')?.addEventListener("click", () => {
  clearTableStatFilter(tableId);
});
