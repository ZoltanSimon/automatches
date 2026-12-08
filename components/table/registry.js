// Named helpers that header attributes can refer to, for the few columns whose
// order or checklist can't be derived from the cell values alone:
//   <th data-compare="position" data-options="player-position-options">
import { compareText } from "../../shared/table/compare.js";

export const comparators = {};

// Option sources: id of a <script type="application/json"> → checklist options.
// The default adapter accepts [{ value, label, group?, icon? }].
export const optionAdapters = {};

export function registerComparator(name, compare) {
  comparators[name] = compare;
}

export function registerOptionAdapter(sourceId, adapter) {
  optionAdapters[sourceId] = adapter;
}

export function readOptionSource(sourceId) {
  const node = document.getElementById(sourceId);
  if (!node) return null;
  try {
    const parsed = JSON.parse(node.textContent || "[]");
    const list = Array.isArray(parsed) ? parsed : [];
    return (optionAdapters[sourceId] || ((items) => items))(list);
  } catch {
    return null;
  }
}

// Checklist built from the column's own values, with how many rows have each.
export function optionsFromValues(values, compare) {
  const counts = new Map();
  values.forEach((value) => {
    [].concat(value).forEach((item) => {
      const text = String(item ?? "").trim();
      if (text && text !== "-" && text !== "—") counts.set(text, (counts.get(text) || 0) + 1);
    });
  });
  return [...counts.entries()]
    .sort(([a], [b]) => (compare ? compare(a, b) : compareText(a, b)))
    .map(([value, count]) => ({ value, label: value, count }));
}
