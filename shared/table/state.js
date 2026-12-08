// Table view state ({ sorts, filters }) and its URL form.
//
// One codec for every table, so a view can be shared or bookmarked. Each table
// gets a prefix ("p" for players → psort / pfilters) so several tables can live
// on one page. The URL keys are the ones the site already used, and old links
// in the "stat~operator~min~max" format still decode.
//
//   psort=goals:desc,apps:asc
//   pfilters=goals:r:5~10|name:t:mull|position:s:GK,DF|date:d:2025-01-01~|sel:b:1
import { normalizeFilter } from "./filters.js";

const SORT_DIRS = new Set(["asc", "desc"]);
const KIND_CODES = { text: "t", range: "r", date: "d", select: "s", bool: "b" };
const CODE_KINDS = Object.fromEntries(Object.entries(KIND_CODES).map(([kind, code]) => [code, kind]));

// asc → desc → none for words, desc → asc → none for numbers (see defaultFirstDir).
export function nextSortDir(currentDir, firstDir = "asc") {
  if (!currentDir) return firstDir;
  if (currentDir === firstDir) return firstDir === "asc" ? "desc" : "asc";
  return null;
}

// Applies a header click. A plain click sorts by that column only; Shift+click
// (multi) adds, flips or removes the column while keeping the others.
export function cycleSort(sorts, key, { firstDir = "asc", multi = false } = {}) {
  const current = (sorts || []).find((sort) => sort.key === key);
  const dir = nextSortDir(current?.dir, firstDir);

  if (!multi) return dir ? [{ key, dir }] : [];

  const others = (sorts || []).filter((sort) => sort.key !== key);
  if (!dir) return others;
  return current
    ? sorts.map((sort) => (sort.key === key ? { key, dir } : sort))
    : [...others, { key, dir }];
}

export function encodeSorts(sorts) {
  return (sorts || []).map(({ key, dir }) => `${encodeURIComponent(key)}:${dir}`).join(",");
}

export function decodeSorts(text, { columns, legacyDir } = {}) {
  if (!text || text === "none") return [];
  const sorts = [];
  for (const part of String(text).split(",")) {
    const [rawKey, rawDir] = part.split(":");
    const key = safeDecode(rawKey);
    // Old links: sort=goals&dir=asc
    const dir = rawDir ?? legacyDir ?? "desc";
    if (!key || !SORT_DIRS.has(dir)) continue;
    if (columns && !columns[key]) continue;
    if (!sorts.some((sort) => sort.key === key)) sorts.push({ key, dir });
  }
  return sorts;
}

function encodeFilterPayload(kind, filter) {
  const enc = (value) => (value === null || value === undefined ? "" : encodeURIComponent(value));
  switch (kind) {
    case "text": return (filter.op === "excludes" ? "!" : "") + enc(filter.q);
    case "range": return `${enc(filter.min)}~${enc(filter.max)}`;
    case "date": return `${enc(filter.from)}~${enc(filter.to)}`;
    case "select": return filter.in.map(enc).join(",");
    case "bool": return filter.is ? "1" : "0";
    default: return "";
  }
}

function decodeFilterPayload(kind, payload) {
  switch (kind) {
    case "text":
      return payload.startsWith("!")
        ? { op: "excludes", q: safeDecode(payload.slice(1)) }
        : { op: "contains", q: safeDecode(payload) };
    case "range": {
      const [min = "", max = ""] = payload.split("~").map(safeDecode);
      return { min, max };
    }
    case "date": {
      const [from = "", to = ""] = payload.split("~").map(safeDecode);
      return { from, to };
    }
    case "select": return { in: payload.split(",").map(safeDecode) };
    case "bool": return { is: payload };
    default: return null;
  }
}

// columns: { [key]: { filter: kind } }. Only known, filterable keys are written
// or read back, which also keeps hand-edited URLs from reaching the server.
export function encodeFilters(filters, columns) {
  return Object.entries(filters || {})
    .map(([key, value]) => {
      const kind = columns[key]?.filter;
      const filter = kind && normalizeFilter(kind, value);
      if (!filter) return null;
      return `${encodeURIComponent(key)}:${KIND_CODES[kind]}:${encodeFilterPayload(kind, filter)}`;
    })
    .filter(Boolean)
    .join("|");
}

export function decodeFilters(text, columns, { resolveLegacyKey } = {}) {
  if (!text) return {};
  const raw = String(text).trim();
  if (raw.startsWith("[") || raw.startsWith("{")) return decodeLegacyJson(raw, columns, resolveLegacyKey);

  const filters = {};
  for (const segment of raw.split("|")) {
    const firstColon = segment.indexOf(":");
    if (firstColon === -1) {
      Object.assign(filters, decodeLegacySegment(segment.split("~"), columns, resolveLegacyKey));
      continue;
    }
    const key = safeDecode(segment.slice(0, firstColon));
    const rest = segment.slice(firstColon + 1);
    const secondColon = rest.indexOf(":");
    const kind = CODE_KINDS[rest.slice(0, secondColon)];
    if (secondColon === -1 || !kind || columns[key]?.filter !== kind) continue;
    const filter = normalizeFilter(kind, decodeFilterPayload(kind, rest.slice(secondColon + 1)));
    if (filter) filters[key] = filter;
  }
  return filters;
}

// --- Old link formats --------------------------------------------------------

// "stat~operator~min~max[~columnIndex]" with gte / lte / between / eq / neq / in /
// contains / ncontains. "neq" has no equivalent any more and is dropped.
function decodeLegacySegment([stat = "", operator = "", min = "", max = "", columnIndex = ""], columns, resolveLegacyKey) {
  const key = resolveLegacyKey ? resolveLegacyKey(stat, columnIndex) : stat;
  const kind = columns[key]?.filter;
  if (!kind) return {};
  const filter = normalizeFilter(kind, legacyToRaw(kind, operator, safeDecode(min), safeDecode(max)));
  return filter ? { [key]: filter } : {};
}

function legacyToRaw(kind, operator, min, max) {
  switch (kind) {
    case "range":
    case "date": {
      const [lo, hi] = kind === "range" ? ["min", "max"] : ["from", "to"];
      if (operator === "gte") return { [lo]: min };
      if (operator === "lte") return { [hi]: max || min };
      if (operator === "between") return { [lo]: min, [hi]: max };
      if (operator === "eq") return { [lo]: min, [hi]: min };
      return null;
    }
    case "text":
      if (operator === "contains") return { op: "contains", q: min };
      if (operator === "ncontains") return { op: "excludes", q: min };
      return null;
    case "select":
      return operator === "in" || operator === "eq" ? { in: min.split(",").map((v) => v.trim()) } : null;
    case "bool":
      return operator === "eq" ? { is: min } : null;
    default:
      return null;
  }
}

function decodeLegacyJson(raw, columns, resolveLegacyKey) {
  try {
    const parsed = JSON.parse(raw);
    return (Array.isArray(parsed) ? parsed : [parsed]).reduce((filters, item) => Object.assign(
      filters,
      decodeLegacySegment(
        [item?.stat, item?.operator, String(item?.min ?? item?.value ?? ""), String(item?.max ?? ""), String(item?.columnIndex ?? "")],
        columns,
        resolveLegacyKey,
      ),
    ), {});
  } catch {
    return {};
  }
}

function safeDecode(value) {
  try {
    return decodeURIComponent(value ?? "");
  } catch {
    return String(value ?? "");
  }
}

// --- Reading and writing URL params ------------------------------------------

// Works with URLSearchParams (browser) and Express's req.query object.
function getParam(params, name) {
  const value = typeof params?.get === "function" ? params.get(name) : params?.[name];
  return Array.isArray(value) ? value[0] : value ?? "";
}

export function paramNames(prefix = "") {
  return { sort: `${prefix}sort`, dir: `${prefix}dir`, filters: `${prefix}filters`, column: `${prefix}col` };
}

export function readState(params, { prefix = "", columns, defaultSort = [], resolveLegacyKey } = {}) {
  const names = paramNames(prefix);
  const legacyDir = getParam(params, names.dir) || undefined;
  const sortText = getParam(params, names.sort);
  let sorts = decodeSorts(sortText, { columns, legacyDir });
  if (resolveLegacyKey && sortText && !sortText.includes(":")) {
    // Old Top Teams links pick For/Against through a separate column index.
    const key = resolveLegacyKey(sortText, getParam(params, names.column));
    sorts = columns[key] ? [{ key, dir: legacyDir === "asc" ? "asc" : "desc" }] : [];
  }
  return {
    sorts: sortText ? sorts : defaultSort.slice(),
    filters: decodeFilters(getParam(params, names.filters), columns, { resolveLegacyKey }),
  };
}

function sameSorts(a, b) {
  return a.length === b.length && a.every((sort, i) => sort.key === b[i].key && sort.dir === b[i].dir);
}

// Writes state into a URLSearchParams. The default sort is left out so the
// canonical URL stays clean; an explicit "no sort" is written as "none".
export function writeState(params, state, { prefix = "", columns, defaultSort = [] } = {}) {
  const names = paramNames(prefix);
  params.delete(names.dir);
  params.delete(names.column);

  if (sameSorts(state.sorts, defaultSort)) params.delete(names.sort);
  else params.set(names.sort, state.sorts.length ? encodeSorts(state.sorts) : "none");

  const filters = encodeFilters(state.filters, columns);
  if (filters) params.set(names.filters, filters);
  else params.delete(names.filters);
  return params;
}
