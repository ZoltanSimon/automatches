// Entry point for the table core (browser and Node).
import { multiSort } from "./compare.js";
import { matchesAll } from "./filters.js";

export * from "./values.js";
export * from "./detect.js";
export * from "./compare.js";
export * from "./filters.js";
export * from "./state.js";
export * from "./columns.js";

// Filters, then sorts. `columns` is the byKey map from defineColumns().
export function queryRows(items, { sorts = [], filters = {} } = {}, { getValue, columns }) {
  const kept = items.filter((item) => matchesAll(item, filters, { getValue, columns }));
  return multiSort(kept, sorts, { getValue, columns });
}
