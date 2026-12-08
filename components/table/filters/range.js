// Min / max filter for number columns. Either side may be left empty.
import { debounce, el, field } from "./fields.js";

function formatHint(number) {
  return Number.isInteger(number) ? String(number) : String(Math.round(number * 100) / 100);
}

export function createRangeFilter({ column, value, onChange, stats }) {
  const makeInput = (current, hint) => {
    const input = el("input", {
      className: "dt-input",
      type: "number",
      step: "any",
      inputmode: "decimal",
      value: current ?? "",
      placeholder: hint === undefined ? "" : formatHint(hint),
    });
    input.setAttribute("enterkeyhint", "done");
    return input;
  };
  const min = makeInput(value?.min, stats?.min);
  const max = makeInput(value?.max, stats?.max);

  const emit = () => onChange({ min: min.value, max: max.value });
  const emitSoon = debounce(emit, 200);
  [min, max].forEach((input) => input.addEventListener("input", emitSoon));

  const note = stats && Number.isFinite(stats.min)
    ? el("p", { className: "dt-filter-note", text: `Values in this table: ${formatHint(stats.min)} to ${formatHint(stats.max)}` })
    : null;

  return {
    element: el("div", { className: "dt-filter-form" }, [
      el("div", { className: "dt-filter-row" }, [field(`Min ${column.label}`, min), field(`Max ${column.label}`, max)]),
      note,
    ]),
    focus: () => min.focus(),
    flush: emitSoon.flush,
  };
}
