// From / to filter for date columns (both days included).
import { el, field } from "./fields.js";

export function createDateFilter({ value, onChange }) {
  const from = el("input", { className: "dt-input", type: "date", value: value?.from || "" });
  const to = el("input", { className: "dt-input", type: "date", value: value?.to || "" });
  const emit = () => onChange({ from: from.value, to: to.value });
  [from, to].forEach((input) => input.addEventListener("change", emit));

  return {
    element: el("div", { className: "dt-filter-form" }, [
      el("div", { className: "dt-filter-row" }, [field("From", from), field("To", to)]),
    ]),
    focus: () => from.focus(),
    flush: emit,
  };
}
