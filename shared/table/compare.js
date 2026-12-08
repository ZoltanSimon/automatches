// Sorting for every column type. Rows are never compared on their display text
// directly: each value is first turned into a sort key for its type.
import { foldText, isEmpty, toBool, toDate, toNumber } from "./values.js";

// sensitivity "base" ignores case and accents; numeric orders "Team 2" before "Team 10".
const collator = new Intl.Collator(undefined, { sensitivity: "base", numeric: true });

export function compareText(a, b) {
  return collator.compare(String(a), String(b));
}

// Returns a comparable key for the type, or null for empty/unparseable values.
export function sortKey(value, type) {
  if (Array.isArray(value)) value = value.find((item) => !isEmpty(item));
  if (isEmpty(value)) return null;
  switch (type) {
    case "number": return toNumber(value);
    case "date": return toDate(value);
    case "boolean": {
      const bool = toBool(value);
      return bool === null ? null : Number(bool);
    }
    default: return String(value).trim();
  }
}

function compareKeys(a, b, type) {
  if (type === "number" || type === "date" || type === "boolean") return a - b;
  const byCollator = compareText(a, b);
  // Collator treats "Müller" and "Muller" as equal; fall back to the folded text
  // so the order is still deterministic.
  return byCollator || compareText(foldText(a), foldText(b));
}

// Sorts items by one or more columns.
//   sorts:    [{ key, dir: "asc" | "desc" }], most important first
//   getValue: (item, key) => raw value
//   columns:  { [key]: { type, compare? } }, compare(a, b) receives sort keys
// Empty values always go last, whatever the direction. Ties keep their original
// order (stable), so a "no sort" state can always be rebuilt from the input.
export function multiSort(items, sorts, { getValue, columns = {} }) {
  const active = (sorts || []).filter((sort) => sort && sort.key && (sort.dir === "asc" || sort.dir === "desc"));
  if (active.length === 0) return items.slice();

  const decorated = items.map((item, index) => ({
    item,
    index,
    keys: active.map(({ key }) => sortKey(getValue(item, key), columns[key]?.type || "text")),
  }));

  decorated.sort((left, right) => {
    for (let i = 0; i < active.length; i += 1) {
      const { key, dir } = active[i];
      const a = left.keys[i];
      const b = right.keys[i];
      if (a === null || b === null) {
        if (a === null && b === null) continue;
        return a === null ? 1 : -1;
      }
      const column = columns[key] || {};
      const result = column.compare ? column.compare(a, b) : compareKeys(a, b, column.type || "text");
      if (result) return dir === "desc" ? -result : result;
    }
    return left.index - right.index;
  });

  return decorated.map(({ item }) => item);
}
