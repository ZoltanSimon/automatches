// All / Yes / No filter for yes-no columns.
import { el, uid } from "./fields.js";

export function createBoolFilter({ column, value, onChange }) {
  const name = uid("dt-bool");
  const current = value ? (value.is ? "1" : "0") : "";
  const choices = [["", "All"], ["1", "Yes"], ["0", "No"]].map(([choice, label]) => {
    const input = el("input", { type: "radio", name, value: choice, checked: choice === current });
    input.addEventListener("change", () => onChange(choice === "" ? null : { is: choice }));
    return el("label", { className: "dt-segment" }, [input, el("span", { text: label })]);
  });

  return {
    element: el("fieldset", { className: "dt-filter-form dt-segments" }, [
      el("legend", { className: "visually-hidden", text: column.label }),
      ...choices,
    ]),
    focus: () => (choices.find((label) => label.querySelector("input").checked) || choices[0]).querySelector("input").focus(),
    flush: () => {},
  };
}
