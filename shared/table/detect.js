// Guesses a column's data type from its values. Tables can override the guess
// per column; detection only fills in what the config leaves out.
import { isEmpty, toBool, toDate, toNumber } from "./values.js";

export const TYPES = Object.freeze(["text", "number", "date", "boolean", "category"]);

// Few distinct, repeating values make a checklist more useful than a text box.
export const MAX_CATEGORIES = 12;

export function detectColumnType(values, { maxCategories = MAX_CATEGORIES } = {}) {
  const present = values.flat().filter((value) => !isEmpty(value));
  if (present.length === 0) return "text";
  if (present.every((value) => toBool(value) !== null)) return "boolean";
  if (present.every((value) => toNumber(value) !== null)) return "number";
  if (present.every((value) => toDate(value) !== null)) return "date";

  const distinct = new Set(present.map((value) => String(value).trim()));
  if (distinct.size <= maxCategories && distinct.size < present.length) return "category";
  return "text";
}

const FILTER_FOR_TYPE = {
  text: "text",
  number: "range",
  date: "date",
  boolean: "bool",
  category: "select",
};

export function defaultFilterFor(type) {
  return FILTER_FOR_TYPE[type] || "text";
}

// Numbers and dates usually matter most at the top (most goals, newest
// transfer); words read naturally A→Z.
export function defaultFirstDir(type) {
  return type === "number" || type === "date" ? "desc" : "asc";
}
