// Sortable, filterable table built on a server-rendered <table>.
//
//   createDataTable(table, { noun: "players", mode: "client", prefix: "p", ... })
//
// Most tables need no JS at all: put data-dt on the <table> and the auto
// enhancer (components/table/auto.js) does this with options read from data-dt-*
// attributes. See docs/tables.md.
//
// Client mode sorts/filters the rows in the page. Server mode only manages the
// UI: it writes the state to the URL and reloads, and the server applies the
// same shared functions (shared/table/) to the full dataset.
import { defineColumns } from "../../shared/table/columns.js";
import { describeFilter, normalizeFilter } from "../../shared/table/filters.js";
import { queryRows } from "../../shared/table/index.js";
import { cycleSort, decodeSorts, readState, writeState } from "../../shared/table/state.js";
import { sortKey } from "../../shared/table/compare.js";
import { LEGACY_KEY_RESOLVERS, TABLE_SPECS } from "../../shared/table-specs.js";
import { columnCells, readColumnConfigs, readRows, refreshRowValues } from "./dom-model.js";
import { enhanceHeader } from "./header-cell.js";
import { closeFilterPanel, openFilterPanel, setFilterPanelStatus } from "./filter-panel.js";
import { createToolbar } from "./toolbar.js";
import { comparators, optionsFromValues, readOptionSource } from "./registry.js";
// Site comparators and checklist sources (data-compare / data-options).
import "./presets.js";
import { createTextFilter } from "./filters/text.js";
import { createRangeFilter } from "./filters/range.js";
import { createDateFilter } from "./filters/date-range.js";
import { createSelectFilter } from "./filters/select.js";
import { createBoolFilter } from "./filters/bool.js";

const FILTER_UIS = {
  text: createTextFilter,
  range: createRangeFilter,
  date: createDateFilter,
  select: createSelectFilter,
  bool: createBoolFilter,
};

// Tables longer than this get their own vertical scroll box so the header can
// stick (a sideways-scrolling container stops a header sticking to the page).
const TALL_TABLE_ROWS = 25;
// The count alone ("Showing 20 teams") only earns a bar on long tables; with
// filters, page context or a server-side table the bar shows anyway.
const COUNT_MIN_ROWS = 25;

function readSettings(table, options) {
  const d = table.dataset;
  const settings = {
    noun: options.noun || (d.dt && d.dt !== "true" ? d.dt : "rows"),
    mode: options.mode || d.dtMode || "client",
    prefix: options.prefix ?? d.dtPrefix ?? null,
    pageSize: Number(options.pageSize ?? d.dtPageSize) || 0,
    pageParam: options.pageParam || d.dtPageParam || null,
    defaultSort: options.defaultSort || decodeSorts(d.dtDefaultSort || ""),
    groupRowSelector: options.groupRowSelector || d.dtGroupRows || null,
    serverTotal: Number(options.serverTotal ?? d.dtTotal) || null,
    serverAll: Number(options.serverAll ?? d.dtAll) || null,
    spec: options.spec || d.dtSpec || null,
    // Page-owned filters outside the table UI (e.g. admin league chips): rows
    // failing this are left out of the table, the counts and the filters.
    isRowIncluded: options.isRowIncluded || null,
    // Re-read cell values before every update, for cells holding inputs.
    liveValues: Boolean(options.liveValues),
  };
  settings.resolveLegacyKey = options.resolveLegacyKey || LEGACY_KEY_RESOLVERS[settings.spec];
  return settings;
}

export function createDataTable(table, options = {}) {
  if (table._dataTable) return table._dataTable;

  const settings = readSettings(table, options);
  const serverMode = settings.mode === "server";
  const listeners = new Set();
  table.classList.add("dt");

  // --- Columns and rows ------------------------------------------------------
  // A shared spec (data-dt-spec) gives the same column types the server uses.
  const specColumns = Object.fromEntries((TABLE_SPECS[settings.spec] || []).map(({ field, ...column }) => [column.key, column]));
  const overrides = { ...specColumns };
  Object.entries(options.columns || {}).forEach(([key, column]) => {
    overrides[key] = { ...overrides[key], ...column };
  });
  const configs = readColumnConfigs(table, overrides);
  let model = readRows(table, configs, { groupRowSelector: settings.groupRowSelector });
  const { list: columns, byKey } = defineColumns(
    configs.map((config) => ({
      ...config,
      ...(config.compareName && comparators[config.compareName] && { compare: comparators[config.compareName] }),
    })),
    { sampleValues: (key) => model.rows.map((row) => row.values[key]) },
  );
  const getValue = (row, key) => row.values[key];

  // --- State -------------------------------------------------------------------
  const urlOptions = { prefix: settings.prefix || "", columns: byKey, defaultSort: settings.defaultSort, resolveLegacyKey: settings.resolveLegacyKey };
  let state = settings.prefix !== null
    ? readState(new URLSearchParams(window.location.search), urlOptions)
    : { sorts: settings.defaultSort.slice(), filters: {} };

  // --- UI ----------------------------------------------------------------------
  const headers = new Map();
  columns.forEach((column) => {
    headers.set(column.key, enhanceHeader(column.th, column, { onSort: sortBy, onOpenFilter: openFilter }));
  });

  // Right before the table, inside its scroll box: many cards are grids that pin
  // the box to a row, so anything placed next to the box would land below it.
  const toolbarAnchor = options.toolbarAnchor || table;
  const toolbar = createToolbar(toolbarAnchor, {
    onRemoveFilter: (key) => {
      clearFilter(key);
      if (!toolbar.focusFirstChip()) headers.get(key)?.filterButton?.focus();
    },
    onRemoveSort: () => {
      const key = state.sorts[0]?.key;
      commit({ ...state, sorts: settings.defaultSort.slice() }, { announce: "Sorting reset" });
      if (!toolbar.focusFirstChip()) byKey[key]?.th.querySelector(".dt-sort")?.focus();
    },
    onReset: reset,
  });

  setupStickyColumns();

  // --- Rendering -----------------------------------------------------------------
  function baseRows() {
    return settings.isRowIncluded ? model.rows.filter((row) => settings.isRowIncluded(row.el)) : model.rows;
  }

  function counts() {
    if (serverMode) {
      const shown = settings.serverTotal ?? model.rows.length;
      return { shown, total: settings.serverAll ?? shown };
    }
    const base = baseRows();
    return { shown: base.filter((row) => row.el.dataset.dtFiltered !== "1").length, total: base.length };
  }

  function countText() {
    const { shown, total } = counts();
    return shown === total ? `Showing ${shown} ${settings.noun}` : `Showing ${shown} of ${total} ${settings.noun}`;
  }

  function applyToRows({ resetPage }) {
    if (settings.liveValues) refreshRowValues(model.rows, configs);
    const result = queryRows(baseRows(), state, { getValue, columns: byKey });
    const kept = new Set(result);
    const order = state.sorts.length ? result : model.rows.filter((row) => kept.has(row));
    const rank = new Map(order.map((row, index) => [row, index]));
    // Rows that are filtered out keep their original relative order at the end.
    const byRank = (a, b) => (rank.get(a) ?? Infinity) - (rank.get(b) ?? Infinity) || a.index - b.index;

    model.rows.forEach((row) => {
      const hidden = !kept.has(row);
      row.el.hidden = hidden;
      if (hidden) row.el.dataset.dtFiltered = "1";
      else delete row.el.dataset.dtFiltered;
    });

    if (model.groups.length) {
      model.groups.forEach((group) => {
        const sorted = group.rows.slice().sort(byRank);
        group.el.after(...sorted.map((row) => row.el));
        const empty = !group.rows.some((row) => kept.has(row));
        group.el.hidden = empty;
        if (empty) group.el.dataset.dtFiltered = "1";
        else delete group.el.dataset.dtFiltered;
      });
    } else {
      const tbody = model.rows[0]?.el.parentElement;
      if (tbody) tbody.append(...model.rows.slice().sort(byRank).map((row) => row.el));
    }

    table._tablePagination?.refresh({ resetPage });
    updateScrollBox();
  }

  function updateScrollBox() {
    const onScreen = model.rows.filter((row) => !row.el.hidden && row.el.style.display !== "none").length;
    table.closest(".table-container")?.classList.toggle("dt-scroll-y", onScreen > TALL_TABLE_ROWS);
  }

  function renderUi() {
    columns.forEach((column) => {
      const filter = state.filters[column.key];
      headers.get(column.key).update(state.sorts, filter ? describeFilter(column.filter, filter) : "");
    });
    const { shown, total } = counts();
    const activeFilters = Object.entries(state.filters).map(([key, filter]) => ({
      key,
      label: byKey[key].label,
      summary: describeFilter(byKey[key].filter, filter),
    }));
    // The sort is shown as a chip only when it isn't the table's own order.
    const customSort = state.sorts.length && !sameSorts(state.sorts, settings.defaultSort);
    toolbar.render({
      shown,
      total,
      noun: settings.noun,
      filters: activeFilters,
      sort: customSort
        ? { label: state.sorts.map((sort) => byKey[sort.key].label).join(", then "), dir: state.sorts[0].dir }
        : null,
      showCount: serverMode || total > COUNT_MIN_ROWS || activeFilters.length > 0,
      canReset: activeFilters.length > 0 || !sameSorts(state.sorts, settings.defaultSort),
    });
    setFilterPanelStatus(serverMode ? "" : countText());
  }

  function syncUrl() {
    if (settings.prefix === null || serverMode) return;
    const params = writeState(new URLSearchParams(window.location.search), state, urlOptions);
    const query = params.toString();
    history.replaceState(history.state, "", query ? `${window.location.pathname}?${query}` : window.location.pathname);
  }

  function navigate() {
    const params = writeState(new URLSearchParams(window.location.search), state, urlOptions);
    if (settings.pageParam) params.delete(settings.pageParam);
    const query = params.toString();
    table.setAttribute("aria-busy", "true");
    window.location.href = query ? `${window.location.pathname}?${query}` : window.location.pathname;
  }

  function commit(next, { announce, resetPage = true } = {}) {
    state = next;
    if (serverMode) {
      renderUi();
      navigate();
      return;
    }
    applyToRows({ resetPage });
    renderUi();
    syncUrl();
    if (announce) toolbar.announce(announce === "count" ? countText() : announce);
    listeners.forEach((listener) => listener(state));
    table.dispatchEvent(new CustomEvent("gf:table-updated", { bubbles: true, detail: { state } }));
  }

  // --- Actions ---------------------------------------------------------------------
  function sortBy(key, { multi = false } = {}) {
    const column = byKey[key];
    if (!column?.sortable) return;
    const sorts = cycleSort(state.sorts, key, { firstDir: column.firstDir, multi });
    const primary = sorts[0];
    const message = primary
      ? `Sorted by ${sorts.map((sort) => `${byKey[sort.key].label}, ${sort.dir === "asc" ? "ascending" : "descending"}`).join(", then ")}`
      : "Sort removed";
    commit({ ...state, sorts }, { announce: message, resetPage: true });
  }

  function setFilter(key, raw, { announce = true } = {}) {
    const column = byKey[key];
    if (!column?.filter) return;
    const filter = normalizeFilter(column.filter, raw);
    const filters = { ...state.filters };
    if (filter) filters[key] = filter;
    else delete filters[key];
    if (JSON.stringify(filters) === JSON.stringify(state.filters)) return;
    commit({ ...state, filters }, { announce: announce ? "count" : null });
  }

  function clearFilter(key) {
    setFilter(key, null);
  }

  function reset() {
    commit({ sorts: settings.defaultSort.slice(), filters: {} }, { announce: "Filters and sorting reset. " });
  }

  function filterContext(column) {
    if (column.filter === "select") {
      const source = column.options || (column.optionsSource && readOptionSource(column.optionsSource));
      return { options: source || optionsFromValues(model.rows.map((row) => row.values[column.key]), column.compare && ((a, b) => column.compare(sortKey(a, column.type), sortKey(b, column.type)))) };
    }
    if (column.filter === "range") {
      const numbers = model.rows.map((row) => sortKey(row.values[column.key], "number")).filter((n) => n !== null);
      return { stats: numbers.length ? { min: Math.min(...numbers), max: Math.max(...numbers) } : null };
    }
    return {};
  }

  function openFilter(key, trigger) {
    const column = byKey[key];
    let pending = state.filters[key] || null;
    const filterUi = FILTER_UIS[column.filter]({
      column,
      value: state.filters[key],
      ...filterContext(column),
      onChange: (raw) => {
        pending = raw;
        if (!serverMode) setFilter(key, raw);
      },
    });
    openFilterPanel({
      trigger,
      anchor: column.th,
      onBeforeFocus: () => headers.get(key).showControls(),
      title: `Filter: ${column.label}`,
      filterUi,
      live: !serverMode,
      onClear: () => {
        pending = null;
        clearFilter(key);
      },
      onClose: ({ submit }) => {
        if (serverMode && submit) setFilter(key, pending);
      },
    });
    setFilterPanelStatus(serverMode ? "" : countText());
  }

  // --- Sticky header rows and first column(s) --------------------------------------------------
  // With two header rows (Goals → For / Ag) the second row sticks below the first.
  function placeHeaderRows() {
    let top = 0;
    Array.from(table.tHead?.rows || []).forEach((tr) => {
      Array.from(tr.cells).forEach((cell) => {
        if (!cell.style.getPropertyValue("--dt-head-top")) cell.style.setProperty("--dt-head-top", `${top}px`);
      });
      top += tr.getBoundingClientRect().height;
    });
  }

  function setupStickyColumns() {
    if ((table.tHead?.rows.length || 0) > 1) {
      placeHeaderRows();
      if (typeof ResizeObserver !== "undefined") {
        new ResizeObserver(() => {
          table.tHead.querySelectorAll("th").forEach((cell) => cell.style.removeProperty("--dt-head-top"));
          placeHeaderRows();
        }).observe(table.tHead);
      }
    }
    if (!columns.some((column) => column.sticky)) return;
    markStickyCells();
    if (typeof ResizeObserver !== "undefined") new ResizeObserver(placeStickyCells).observe(table);
  }

  function markStickyCells() {
    const sticky = columns.filter((column) => column.sticky);
    if (!sticky.length) return;
    sticky.forEach((column) => [column.th, ...columnCells(table, column)].forEach((cell) => cell.classList.add("dt-sticky")));
    const lastSticky = sticky.at(-1);
    [lastSticky.th, ...columnCells(table, lastSticky)].forEach((cell) => {
      // Only the right-most cell of a multi-cell column (picture + name) draws the edge.
      if (!cell.nextElementSibling?.classList.contains("dt-sticky")) cell.classList.add("dt-sticky--last");
    });
    placeStickyCells();
  }

  // Frozen cells are the first cells of each row; each sits right of the ones
  // before it, so offsets add up real widths (a column may span two cells).
  function placeStickyCells() {
    Array.from(table.rows).forEach((tr) => {
      let left = 0;
      for (const cell of tr.cells) {
        if (!cell.classList.contains("dt-sticky")) break;
        cell.style.setProperty("--dt-sticky-left", `${left}px`);
        left += cell.getBoundingClientRect().width;
      }
    });
  }

  // --- Start ------------------------------------------------------------------------
  if (serverMode) updateScrollBox();
  else applyToRows({ resetPage: false });
  renderUi();

  const api = {
    table,
    columns: byKey,
    getState: () => state,
    sortBy,
    setFilter,
    clearFilter,
    reset,
    setSorts: (sorts) => commit({ ...state, sorts }, { resetPage: true }),
    // Re-reads cell values (after the page changed cells, e.g. live scores).
    refresh() {
      refreshRowValues(model.rows, configs);
      commit(state, { resetPage: false });
    },
    // Re-reads the rows themselves, after the page rebuilt the table body.
    reload() {
      model = readRows(table, configs, { groupRowSelector: settings.groupRowSelector });
      markStickyCells();
      commit(state, { resetPage: true });
    },
    // Re-applies sorting and filtering, e.g. after a page-owned filter changed.
    update() {
      commit(state, { resetPage: true });
    },
    onChange(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    close: closeFilterPanel,
  };
  table._dataTable = api;
  return api;
}

function sameSorts(a, b) {
  return a.length === b.length && a.every((sort, i) => sort.key === b[i].key && sort.dir === b[i].dir);
}
