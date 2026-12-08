// Column definitions. A table is described by a list of these; everything else
// (sorting, filtering, URL state, header UI) is derived from them.
//
//   {
//     key: "goals",             // unique per table; also the URL key
//     label: "Goals",           // used in chips, filter titles and announcements
//     type: "number",           // text | number | date | boolean | category (auto-detected when omitted)
//     filter: "range",          // text | range | date | select | bool | false (default from type)
//     sortable: true,           // default true
//     firstDir: "desc",         // first click direction (default from type)
//     compare: (a, b) => …,     // optional custom order on sort keys (e.g. GK before DF)
//     options: [{ value, label }], // optional fixed checklist for select filters
//   }
import { defaultFilterFor, defaultFirstDir, detectColumnType } from "./detect.js";

export const FILTER_FOR = Object.freeze(["text", "range", "date", "select", "bool"]);

// Fills in type, filter kind and first sort direction. `sampleValues(key)` is
// only called for columns without an explicit type.
export function defineColumns(configs, { sampleValues } = {}) {
  const byKey = {};
  const list = configs.map((config) => {
    if (!config?.key) throw new Error("Table column needs a key");
    if (byKey[config.key]) throw new Error(`Duplicate table column key: ${config.key}`);

    const type = config.type || (sampleValues ? detectColumnType(sampleValues(config.key)) : "text");
    const filter = config.filter === false ? false : (FILTER_FOR.includes(config.filter) ? config.filter : defaultFilterFor(type));
    const column = {
      ...config,
      label: config.label || config.key,
      type,
      filter,
      sortable: config.sortable !== false,
      firstDir: config.firstDir === "asc" || config.firstDir === "desc" ? config.firstDir : defaultFirstDir(type),
    };
    byKey[column.key] = column;
    return column;
  });
  return { list, byKey };
}
