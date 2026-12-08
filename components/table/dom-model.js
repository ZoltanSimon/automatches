// Reads a server-rendered <table> into columns and rows, so the table logic can
// work on plain values instead of DOM cells.
//
// Header conventions (all optional; see docs/tables.md):
//   <th data-key="goals" data-type="number" data-filter="range" data-label="Goals"
//       data-first-dir="desc" data-sortable="false" data-compare="position"
//       data-options="player-position-options" data-sticky>
// Body cells may carry the raw value in data-v (sortable number/ISO date) or a
// list in data-vs ("GK|DF"); otherwise the cell text is used.

const WHITESPACE_RE = /\s+/g;

function cleanText(text) {
  return String(text || "").replace(WHITESPACE_RE, " ").trim();
}

function slug(text) {
  return cleanText(text).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "col";
}

// Maps header cells to column positions, honouring rowspan/colspan, so tables
// with grouped headers (Goals → For / Ag) still line up with their body cells.
export function readHeaderGrid(table) {
  const rows = Array.from(table.tHead?.rows || []);
  const taken = rows.map(() => []);
  const cells = [];
  rows.forEach((tr, rowIndex) => {
    let col = 0;
    Array.from(tr.cells).forEach((cell) => {
      while (taken[rowIndex][col]) col += 1;
      const rowSpan = Math.max(1, cell.rowSpan || 1);
      const colSpan = Math.max(1, cell.colSpan || 1);
      for (let r = rowIndex; r < Math.min(rows.length, rowIndex + rowSpan); r += 1) {
        for (let c = col; c < col + colSpan; c += 1) taken[r][c] = true;
      }
      cells.push({ cell, col, span: colSpan, leaf: rowIndex + rowSpan >= rows.length });
      col += colSpan;
    });
  });
  return cells;
}

// Label for chips and announcements: explicit label, then title, then text.
export function headerLabel(th) {
  return cleanText(th.dataset.label || th.getAttribute("title") || th.textContent) || "Column";
}

// Column configs from header attributes; JS configs (same keys) win.
export function readColumnConfigs(table, overrides = {}) {
  const used = new Set();
  return readHeaderGrid(table)
    .filter(({ leaf, cell }) => leaf && !cell.hasAttribute("data-dt-ignore"))
    .map(({ cell, col, span }) => {
      const label = headerLabel(cell);
      let key = cell.dataset.key || cell.dataset.stat || slug(label);
      while (used.has(key)) key = `${key}-${col}`;
      used.add(key);
      const d = cell.dataset;
      const config = {
        key,
        label,
        th: cell,
        col,
        span,
        ...(d.type && { type: d.type }),
        ...(d.filter && { filter: d.filter === "none" ? false : d.filter }),
        ...(d.firstDir && { firstDir: d.firstDir }),
        ...(d.sortable === "false" && { sortable: false }),
        ...(d.compare && { compareName: d.compare }),
        ...(d.options && { optionsSource: d.options }),
        ...(cell.hasAttribute("data-sticky") && { sticky: true }),
      };
      return { ...config, ...(overrides[key] || {}) };
    });
}

// Column start index of every cell in a body row (rows may use colspan).
function cellPositions(row) {
  let col = 0;
  return Array.from(row.cells).map((cell) => {
    const position = { cell, col };
    col += Math.max(1, cell.colSpan || 1);
    return position;
  });
}

function cellValue(cell) {
  if (cell.dataset.vs !== undefined) return cell.dataset.vs.split("|").map(cleanText).filter(Boolean);
  if (cell.dataset.v !== undefined) return cell.dataset.v;
  const input = cell.querySelector("input:not([type=hidden]):not([type=checkbox]), select, textarea");
  if (input) return input.value;
  const checkbox = cell.querySelector("input[type=checkbox]");
  if (checkbox) return checkbox.checked ? "yes" : "no";
  const text = cleanText(cell.textContent);
  if (text) return text;
  // Icon-only cells (flags, logos): the image's alt/title names it.
  const img = cell.querySelector("img[alt]:not([alt='']), img[title], [title]");
  return cleanText(img?.getAttribute("alt") || img?.getAttribute("title") || cell.getAttribute("title"));
}

function rowValues(row, columns) {
  const positions = cellPositions(row);
  const values = {};
  columns.forEach((column) => {
    const cells = positions
      .filter(({ col }) => col >= column.col && col < column.col + column.span)
      .map(({ cell }) => cell);
    if (column.value) {
      values[column.key] = column.value(cells, row);
      return;
    }
    const explicit = cells.find((cell) => cell.dataset.v !== undefined || cell.dataset.vs !== undefined);
    if (explicit) {
      values[column.key] = cellValue(explicit);
      return;
    }
    const parts = cells.map(cellValue).filter((value) => value !== "");
    values[column.key] = parts.length > 1 ? parts.join(" ") : parts[0] ?? "";
  });
  return values;
}

// Rows of the table body. Group rows (e.g. a league name above its matches)
// are kept apart so sorting and filtering happen inside each group.
export function readRows(table, columns, { groupRowSelector } = {}) {
  const rows = [];
  const groups = [];
  let group = null;
  Array.from(table.tBodies).forEach((tbody) => {
    Array.from(tbody.rows).forEach((tr) => {
      if (groupRowSelector && tr.matches(groupRowSelector)) {
        group = { el: tr, rows: [] };
        groups.push(group);
        return;
      }
      if (tr.hasAttribute("data-dt-skip")) return;
      const row = { el: tr, index: rows.length, group, values: rowValues(tr, columns) };
      group?.rows.push(row);
      rows.push(row);
    });
  });
  return { rows, groups };
}

export function refreshRowValues(rows, columns) {
  rows.forEach((row) => {
    row.values = rowValues(row.el, columns);
  });
}

// Every body cell that belongs to a column, e.g. for sticky columns.
export function columnCells(table, column) {
  const cells = [];
  Array.from(table.tBodies).forEach((tbody) => Array.from(tbody.rows).forEach((tr) => {
    cellPositions(tr).forEach(({ cell, col }) => {
      if (col >= column.col && col < column.col + column.span) cells.push(cell);
    });
  }));
  return cells;
}
