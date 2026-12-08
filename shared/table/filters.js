// Filter predicates, one per filter kind. The same functions run in the browser
// (client tables) and on the server (Top Players, Top Teams), so a filter means
// the same thing everywhere.
//
// Filter values by kind:
//   text   { op: "contains" | "excludes", q: "mull" }
//   range  { min: 5, max: null }              (inclusive, either side optional)
//   date   { from: "2025-01-01", to: null }   (inclusive, ISO days)
//   select { in: ["GK", "DF"] }
//   bool   { is: true }
import { foldText, isEmpty, toBool, toDate, toNumber } from "./values.js";

export const FILTER_KINDS = Object.freeze(["text", "range", "date", "select", "bool"]);

const DAY_MS = 24 * 60 * 60 * 1000;

function cleanNumber(value) {
  return value === "" || value === undefined ? null : toNumber(value);
}

// Turns loose input (form fields, URL pieces) into a canonical filter value,
// or null when the filter would not restrict anything.
export function normalizeFilter(kind, raw) {
  if (raw === null || raw === undefined) return null;
  switch (kind) {
    case "text": {
      const q = String(typeof raw === "object" ? raw.q ?? "" : raw).trim();
      if (!q) return null;
      return { op: raw?.op === "excludes" ? "excludes" : "contains", q };
    }
    case "range": {
      let min = cleanNumber(raw.min);
      let max = cleanNumber(raw.max);
      if (min === null && max === null) return null;
      if (min !== null && max !== null && min > max) [min, max] = [max, min];
      return { min, max };
    }
    case "date": {
      const from = toDate(raw.from) !== null ? String(raw.from).slice(0, 10) : null;
      const to = toDate(raw.to) !== null ? String(raw.to).slice(0, 10) : null;
      if (!from && !to) return null;
      if (from && to && from > to) return { from: to, to: from };
      return { from, to };
    }
    case "select": {
      const values = (Array.isArray(raw) ? raw : raw.in || []).map((v) => String(v)).filter(Boolean);
      return values.length ? { in: [...new Set(values)] } : null;
    }
    case "bool": {
      const source = typeof raw === "object" ? raw.is : raw;
      // URLs carry booleans as "1"/"0"; toBool alone deliberately rejects digits.
      const is = source === 1 || source === "1" ? true : source === 0 || source === "0" ? false : toBool(source);
      return is === null ? null : { is };
    }
    default:
      return null;
  }
}

function asList(value) {
  return Array.isArray(value) ? value : [value];
}

// Whether one cell value passes one filter. Cells may hold several values
// (e.g. primary + secondary position); the cell passes when any of them does,
// except "excludes", which needs all of them to pass.
export function matchesFilter(kind, filter, cellValue) {
  if (!filter) return true;
  const values = asList(cellValue).filter((value) => !isEmpty(value));

  switch (kind) {
    case "text": {
      const needle = foldText(filter.q);
      const hit = values.some((value) => foldText(value).includes(needle));
      return filter.op === "excludes" ? !hit : hit;
    }
    case "range":
      return values.some((value) => {
        const number = toNumber(value);
        if (number === null) return false;
        if (filter.min !== null && filter.min !== undefined && number < filter.min) return false;
        if (filter.max !== null && filter.max !== undefined && number > filter.max) return false;
        return true;
      });
    case "date": {
      const from = filter.from ? toDate(filter.from) : null;
      // "to" is a whole day, so include everything up to its last millisecond.
      const to = filter.to ? toDate(filter.to) + DAY_MS - 1 : null;
      return values.some((value) => {
        const time = toDate(value);
        if (time === null) return false;
        return (from === null || time >= from) && (to === null || time <= to);
      });
    }
    case "select": {
      // Folded on both sides: old links carry lowercase position codes ("gk").
      const wanted = new Set(filter.in.map(foldText));
      return values.some((value) => wanted.has(foldText(value)));
    }
    case "bool":
      return values.some((value) => toBool(value) === filter.is);
    default:
      return true;
  }
}

// Whether an item passes every active filter.
//   filters:  { [key]: filterValue }
//   columns:  { [key]: { filter: kind } }
export function matchesAll(item, filters, { getValue, columns = {} }) {
  for (const [key, filter] of Object.entries(filters || {})) {
    const kind = columns[key]?.filter;
    if (!kind || !filter) continue;
    if (!matchesFilter(kind, filter, getValue(item, key))) return false;
  }
  return true;
}

// Short human summary, used for chips ("Goals ≥ 5", "Name contains mull").
export function describeFilter(kind, filter) {
  if (!filter) return "";
  switch (kind) {
    case "text": return `${filter.op === "excludes" ? "excludes" : "contains"} “${filter.q}”`;
    case "range":
      if (filter.min !== null && filter.max !== null) {
        return filter.min === filter.max ? `= ${filter.min}` : `${filter.min}–${filter.max}`;
      }
      return filter.min !== null ? `≥ ${filter.min}` : `≤ ${filter.max}`;
    case "date":
      if (filter.from && filter.to) return `${filter.from} – ${filter.to}`;
      return filter.from ? `from ${filter.from}` : `until ${filter.to}`;
    case "select": return filter.in.length <= 3 ? filter.in.join(", ") : `${filter.in.length} selected`;
    case "bool": return filter.is ? "yes" : "no";
    default: return "";
  }
}
