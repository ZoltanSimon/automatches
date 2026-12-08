// "Contains" / "doesn't contain" text filter. Matching ignores case and accents
// (see shared/table/filters.js), so "Muller" finds "Müller".
import { debounce, el, field } from "./fields.js";

export function createTextFilter({ column, value, onChange }) {
  const op = el("select", { className: "dt-input" }, [
    new Option("Contains", "contains"),
    new Option("Doesn't contain", "excludes"),
  ]);
  op.value = value?.op || "contains";
  const input = el("input", {
    className: "dt-input",
    type: "search",
    autocomplete: "off",
    spellcheck: "false",
    value: value?.q || "",
    placeholder: `Type part of a ${column.label.toLowerCase()}…`,
  });
  input.setAttribute("enterkeyhint", "done");

  const emit = () => onChange({ op: op.value, q: input.value });
  const emitSoon = debounce(emit, 200);
  input.addEventListener("input", emitSoon);
  op.addEventListener("change", emit);

  return {
    element: el("div", { className: "dt-filter-form" }, [field("Match", op), field(column.label, input)]),
    focus: () => input.focus(),
    flush: emitSoon.flush,
  };
}
