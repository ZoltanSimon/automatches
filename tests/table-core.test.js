// Unit tests for the shared table core (shared/table/): value parsing, type
// detection, sorting, filtering and the URL state codec. Pure functions only,
// no DOM.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  cycleSort,
  decodeFilters,
  defineColumns,
  detectColumnType,
  encodeFilters,
  foldText,
  isEmpty,
  matchesFilter,
  multiSort,
  normalizeFilter,
  queryRows,
  readState,
  toDate,
  toNumber,
  writeState,
} from "../shared/table/index.js";

const get = (item, key) => item[key];

test("values: placeholders count as empty", () => {
  for (const value of [null, undefined, "", " ", "-", "—", "N/A", NaN, []]) {
    assert.equal(isEmpty(value), true, `${String(value)} should be empty`);
  }
  for (const value of [0, "0", "Müller", false]) assert.equal(isEmpty(value), false);
});

test("values: foldText removes accents and special letters", () => {
  assert.equal(foldText("Müller"), "muller");
  assert.equal(foldText("  Ødegaard "), "odegaard");
  assert.equal(foldText("Łukasz Fabiański"), "lukasz fabianski");
  assert.equal(foldText("Çalhanoğlu"), "calhanoglu");
  assert.equal(foldText("Großkreutz"), "grosskreutz");
});

test("values: toNumber parses cell text and rejects non-numbers", () => {
  assert.equal(toNumber("1.5"), 1.5);
  assert.equal(toNumber("−2"), -2);
  assert.equal(toNumber("75%"), 75);
  assert.equal(toNumber("1,234"), 1234);
  assert.equal(toNumber(0), 0);
  for (const value of ["", "—", "abc", "1.5M", "2 - 1", true]) assert.equal(toNumber(value), null);
});

test("values: toDate reads ISO and dd/mm/yyyy, rejects impossible days", () => {
  assert.equal(toDate("2025-08-01"), Date.UTC(2025, 7, 1));
  assert.equal(toDate("01/08/2025"), Date.UTC(2025, 7, 1));
  assert.equal(toDate("1.8.2025"), Date.UTC(2025, 7, 1));
  assert.equal(toDate("2025-08-01T19:30"), Date.UTC(2025, 7, 1, 19, 30));
  assert.equal(toDate("31/02/2025"), null);
  assert.equal(toDate("Loan"), null);
});

test("detect: picks the type from values", () => {
  assert.equal(detectColumnType(["1", "2.5", "—", "10"]), "number");
  assert.equal(detectColumnType(["2025-01-01", "01/02/2025"]), "date");
  assert.equal(detectColumnType(["yes", "no", "Yes"]), "boolean");
  assert.equal(detectColumnType(["GK", "DF", "DF", "MF", "FW", "FW"]), "category");
  assert.equal(detectColumnType(["Salah", "Haaland", "Saka"]), "text");
  assert.equal(detectColumnType(["", "-"]), "text");
  // 0/1 stay numbers, not booleans
  assert.equal(detectColumnType(["0", "1", "1"]), "number");
});

test("defineColumns: fills type, filter and first direction; honours overrides", () => {
  const { byKey } = defineColumns(
    [
      { key: "name" },
      { key: "goals", type: "number" },
      { key: "pos" },
      { key: "rank", type: "number", firstDir: "asc", filter: false },
    ],
    { sampleValues: (key) => (key === "pos" ? ["GK", "GK", "DF"] : ["a", "b"]) },
  );
  assert.deepEqual([byKey.name.type, byKey.name.filter, byKey.name.firstDir], ["text", "text", "asc"]);
  assert.deepEqual([byKey.goals.filter, byKey.goals.firstDir], ["range", "desc"]);
  assert.equal(byKey.pos.filter, "select");
  assert.deepEqual([byKey.rank.filter, byKey.rank.firstDir], [false, "asc"]);
  assert.throws(() => defineColumns([{ key: "a" }, { key: "a" }]));
});

test("sort: numbers, empty values always last, both directions", () => {
  const rows = [{ g: "10" }, { g: "—" }, { g: "1.5" }, { g: "2" }, { g: "" }];
  const columns = { g: { type: "number" } };
  const asc = multiSort(rows, [{ key: "g", dir: "asc" }], { getValue: get, columns }).map((r) => r.g);
  const desc = multiSort(rows, [{ key: "g", dir: "desc" }], { getValue: get, columns }).map((r) => r.g);
  assert.deepEqual(asc, ["1.5", "2", "10", "—", ""]);
  assert.deepEqual(desc, ["10", "2", "1.5", "—", ""]);
});

test("sort: text is locale-aware, case/accent-insensitive and numeric-aware", () => {
  const rows = ["zeta", "Émile", "alpha", "Team 10", "Team 2", "beta"].map((name) => ({ name }));
  const sorted = multiSort(rows, [{ key: "name", dir: "asc" }], { getValue: get, columns: { name: { type: "text" } } });
  assert.deepEqual(sorted.map((r) => r.name), ["alpha", "beta", "Émile", "Team 2", "Team 10", "zeta"]);
});

test("sort: dates, stable ties and multi-column", () => {
  const rows = [
    { id: 1, pts: 10, gd: 3, date: "01/08/2025" },
    { id: 2, pts: 12, gd: 1, date: "2025-07-01" },
    { id: 3, pts: 10, gd: 5, date: "2025-09-15" },
    { id: 4, pts: 10, gd: 3, date: "" },
  ];
  const columns = { pts: { type: "number" }, gd: { type: "number" }, date: { type: "date" } };
  const byPtsGd = multiSort(rows, [{ key: "pts", dir: "desc" }, { key: "gd", dir: "desc" }], { getValue: get, columns });
  assert.deepEqual(byPtsGd.map((r) => r.id), [2, 3, 1, 4]); // 1 and 4 tie → original order
  const byDate = multiSort(rows, [{ key: "date", dir: "desc" }], { getValue: get, columns });
  assert.deepEqual(byDate.map((r) => r.id), [3, 1, 2, 4]);
  assert.deepEqual(multiSort(rows, [], { getValue: get, columns }).map((r) => r.id), [1, 2, 3, 4]);
});

test("sort: custom compare per column", () => {
  const order = ["GK", "DF", "MF", "FW"];
  const columns = { pos: { type: "category", compare: (a, b) => order.indexOf(a) - order.indexOf(b) } };
  const rows = ["FW", "GK", "MF", "DF"].map((pos) => ({ pos }));
  assert.deepEqual(multiSort(rows, [{ key: "pos", dir: "asc" }], { getValue: get, columns }).map((r) => r.pos), order);
});

test("filter: text contains/excludes ignores case and accents", () => {
  const contains = normalizeFilter("text", { q: "MULLER" });
  assert.equal(matchesFilter("text", contains, "Thomas Müller"), true);
  assert.equal(matchesFilter("text", contains, "Kane"), false);
  assert.equal(matchesFilter("text", contains, ""), false);
  const excludes = normalizeFilter("text", { op: "excludes", q: "müller" });
  assert.equal(matchesFilter("text", excludes, "Thomas Muller"), false);
  assert.equal(matchesFilter("text", excludes, "Kane"), true);
  assert.equal(normalizeFilter("text", { q: "   " }), null);
});

test("filter: number ranges are inclusive, open-ended and swap reversed bounds", () => {
  const range = normalizeFilter("range", { min: "10", max: "5" });
  assert.deepEqual(range, { min: 5, max: 10 });
  assert.equal(matchesFilter("range", range, "5"), true);
  assert.equal(matchesFilter("range", range, 10), true);
  assert.equal(matchesFilter("range", range, "10.5"), false);
  assert.equal(matchesFilter("range", range, "—"), false);
  const atLeast = normalizeFilter("range", { min: "0" });
  assert.equal(matchesFilter("range", atLeast, "0"), true);
  assert.equal(matchesFilter("range", atLeast, "-1"), false);
  assert.equal(normalizeFilter("range", { min: "", max: "" }), null);
});

test("filter: date ranges include the whole 'to' day", () => {
  const filter = normalizeFilter("date", { from: "2025-08-01", to: "2025-08-31" });
  assert.equal(matchesFilter("date", filter, "2025-08-31T21:00"), true);
  assert.equal(matchesFilter("date", filter, "01/08/2025"), true);
  assert.equal(matchesFilter("date", filter, "2025-09-01"), false);
  assert.equal(matchesFilter("date", filter, ""), false);
});

test("filter: select checklists and multi-value cells", () => {
  const filter = normalizeFilter("select", { in: ["gk", "DF"] });
  assert.equal(matchesFilter("select", filter, "GK"), true);
  assert.equal(matchesFilter("select", filter, ["MF", "DF"]), true);
  assert.equal(matchesFilter("select", filter, "FW"), false);
  assert.equal(normalizeFilter("select", { in: [] }), null);
});

test("filter: booleans", () => {
  const yes = normalizeFilter("bool", { is: "1" });
  assert.deepEqual(yes, { is: true });
  assert.equal(matchesFilter("bool", yes, true), true);
  assert.equal(matchesFilter("bool", yes, "no"), false);
  assert.equal(matchesFilter("bool", yes, ""), false);
});

test("queryRows filters then sorts", () => {
  const { byKey } = defineColumns([{ key: "name", type: "text" }, { key: "goals", type: "number" }]);
  const rows = [
    { name: "Müller", goals: 3 },
    { name: "Mullins", goals: 9 },
    { name: "Kane", goals: 20 },
  ];
  const result = queryRows(rows, { sorts: [{ key: "goals", dir: "desc" }], filters: { name: { op: "contains", q: "mull" } } }, { getValue: get, columns: byKey });
  assert.deepEqual(result.map((r) => r.name), ["Mullins", "Müller"]);
});

test("cycleSort: type-based first direction, then none; Shift adds columns", () => {
  assert.deepEqual(cycleSort([], "goals", { firstDir: "desc" }), [{ key: "goals", dir: "desc" }]);
  assert.deepEqual(cycleSort([{ key: "goals", dir: "desc" }], "goals", { firstDir: "desc" }), [{ key: "goals", dir: "asc" }]);
  assert.deepEqual(cycleSort([{ key: "goals", dir: "asc" }], "goals", { firstDir: "desc" }), []);
  assert.deepEqual(cycleSort([{ key: "goals", dir: "desc" }], "name", { firstDir: "asc" }), [{ key: "name", dir: "asc" }]);
  const multi = cycleSort([{ key: "goals", dir: "desc" }], "name", { firstDir: "asc", multi: true });
  assert.deepEqual(multi, [{ key: "goals", dir: "desc" }, { key: "name", dir: "asc" }]);
  assert.deepEqual(cycleSort(multi, "goals", { firstDir: "desc", multi: true }), [{ key: "goals", dir: "asc" }, { key: "name", dir: "asc" }]);
});

const urlColumns = defineColumns([
  { key: "name", type: "text" },
  { key: "goals", type: "number" },
  { key: "date", type: "date" },
  { key: "position", type: "category" },
  { key: "sel", type: "boolean" },
]).byKey;

test("state: URL round trip including awkward characters", () => {
  const state = {
    sorts: [{ key: "goals", dir: "desc" }, { key: "name", dir: "asc" }],
    filters: {
      name: { op: "excludes", q: "a|b:c~d,é" },
      goals: { min: 5, max: null },
      date: { from: "2025-01-01", to: null },
      position: { in: ["GK", "DF"] },
      sel: { is: false },
    },
  };
  const params = writeState(new URLSearchParams(), state, { prefix: "p", columns: urlColumns });
  const back = readState(new URLSearchParams(params.toString()), { prefix: "p", columns: urlColumns });
  assert.deepEqual(back, state);
});

test("state: default sort is omitted, explicit none is kept", () => {
  const defaultSort = [{ key: "goals", dir: "desc" }];
  const params = writeState(new URLSearchParams(), { sorts: defaultSort, filters: {} }, { prefix: "p", columns: urlColumns, defaultSort });
  assert.equal(params.toString(), "");
  writeState(params, { sorts: [], filters: {} }, { prefix: "p", columns: urlColumns, defaultSort });
  assert.equal(params.get("psort"), "none");
  assert.deepEqual(readState(params, { prefix: "p", columns: urlColumns, defaultSort }).sorts, []);
  assert.deepEqual(readState(new URLSearchParams(), { prefix: "p", columns: urlColumns, defaultSort }).sorts, defaultSort);
});

test("state: old links still decode (sort+dir, stat~op~min~max, JSON, Express query)", () => {
  const legacy = readState(
    { psort: "goals", pdir: "asc", pfilters: "goals~gte~5~|goals~neq~3~|position~in~gk,df~|name~ncontains~kane~|date~between~2025-01-01~2025-02-01" },
    { prefix: "p", columns: urlColumns },
  );
  assert.deepEqual(legacy.sorts, [{ key: "goals", dir: "asc" }]);
  assert.deepEqual(legacy.filters, {
    goals: { min: 5, max: null },
    position: { in: ["gk", "df"] },
    name: { op: "excludes", q: "kane" },
    date: { from: "2025-01-01", to: "2025-02-01" },
  });
  const json = decodeFilters(JSON.stringify([{ stat: "goals", operator: "between", min: "2", max: "4" }]), urlColumns);
  assert.deepEqual(json, { goals: { min: 2, max: 4 } });
  // Unknown columns and kinds never get through.
  assert.deepEqual(decodeFilters("evil:r:1~2|goals:t:x|nope~gte~1", urlColumns), {});
  assert.equal(encodeFilters({ evil: { q: "x" } }, urlColumns), "");
});

test("state: legacy column index resolves For/Against keys", () => {
  const columns = defineColumns([{ key: "goalsFor", type: "number" }, { key: "goalsAgainst", type: "number" }]).byKey;
  const resolveLegacyKey = (stat, col) => (stat === "goals" ? (Number(col) % 2 ? "goalsAgainst" : "goalsFor") : stat);
  const state = readState({ tsort: "goals", tdir: "asc", tcol: "7", tfilters: "goals~gte~3~~6" }, { prefix: "t", columns, resolveLegacyKey });
  assert.deepEqual(state.sorts, [{ key: "goalsAgainst", dir: "asc" }]);
  assert.deepEqual(state.filters, { goalsFor: { min: 3, max: null } });
});
