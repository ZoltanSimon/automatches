// Checklist filter for columns with few distinct values (position, league,
// status). Long lists (nations) get a search box; grouped options (positions
// by line) get a "select all" toggle per group.
import { foldText } from "../../../shared/table/values.js";
import { debounce, el } from "./fields.js";

const SEARCH_THRESHOLD = 12;

// options: [{ value, label, group?, icon?, count? }]
export function createSelectFilter({ column, value, onChange, options }) {
  const selected = new Set((value?.in || []).map(foldText));
  const boxes = [];

  const emit = () => onChange({ in: boxes.filter((box) => box.checked).map((box) => box.value) });

  const optionRow = (option) => {
    const box = el("input", { type: "checkbox", value: option.value, checked: selected.has(foldText(option.value)) });
    box.addEventListener("change", () => {
      syncGroups();
      emit();
    });
    boxes.push(box);
    return el("label", { className: "dt-check", title: option.title, "data-search": foldText(`${option.label} ${option.value} ${option.title || ""}`) }, [
      box,
      option.icon ? el("img", { className: "dt-check__icon", src: option.icon, alt: "", loading: "lazy", width: 20, height: 20 }) : null,
      el("span", { className: "dt-check__label", text: option.label }),
      option.count !== undefined ? el("span", { className: "dt-check__count", text: String(option.count) }) : null,
    ]);
  };

  // Group options keep their given order; ungrouped options form one list.
  const groups = new Map();
  options.forEach((option) => {
    const name = option.group || "";
    if (!groups.has(name)) groups.set(name, []);
    groups.get(name).push(option);
  });

  const groupToggles = [];
  const list = el("div", { className: "dt-checklist", role: "group", "aria-label": column.label });
  groups.forEach((groupOptions, name) => {
    const rows = groupOptions.map(optionRow);
    if (!name) {
      list.append(...rows);
      return;
    }
    const groupBoxes = boxes.slice(boxes.length - rows.length);
    const toggle = el("input", { type: "checkbox" });
    toggle.addEventListener("change", () => {
      groupBoxes.forEach((box) => { box.checked = toggle.checked; });
      emit();
    });
    groupToggles.push({ toggle, groupBoxes });
    list.append(el("fieldset", { className: "dt-check-group" }, [
      el("legend", {}, [el("label", { className: "dt-check dt-check--group" }, [toggle, el("span", { text: `All ${name.toLowerCase()}s` })])]),
      el("div", { className: "dt-check-group__options" }, rows),
    ]));
  });

  function syncGroups() {
    groupToggles.forEach(({ toggle, groupBoxes }) => {
      const checked = groupBoxes.filter((box) => box.checked).length;
      toggle.checked = checked === groupBoxes.length;
      toggle.indeterminate = checked > 0 && checked < groupBoxes.length;
    });
  }
  syncGroups();

  const clearButton = el("button", { type: "button", className: "dt-link-btn", text: "Clear selection" });
  clearButton.addEventListener("click", () => {
    boxes.forEach((box) => { box.checked = false; });
    syncGroups();
    emit();
  });

  let search = null;
  const empty = el("p", { className: "dt-filter-note", text: "No matches", hidden: true });
  if (options.length > SEARCH_THRESHOLD) {
    search = el("input", { className: "dt-input", type: "search", autocomplete: "off", placeholder: `Search ${column.label.toLowerCase()}…`, "aria-label": `Search ${column.label}` });
    search.addEventListener("input", debounce(() => {
      const needle = foldText(search.value);
      let visible = 0;
      list.querySelectorAll(".dt-check[data-search]").forEach((row) => {
        row.hidden = Boolean(needle) && !row.dataset.search.includes(needle);
        if (!row.hidden) visible += 1;
      });
      list.querySelectorAll(".dt-check-group").forEach((group) => {
        group.hidden = !group.querySelector(".dt-check[data-search]:not([hidden])");
      });
      empty.hidden = visible > 0;
    }, 150));
  }

  return {
    element: el("div", { className: "dt-filter-form" }, [search, list, empty, el("div", { className: "dt-filter-row dt-filter-row--end" }, [clearButton])]),
    focus: () => (search || boxes[0])?.focus(),
    flush: () => {},
  };
}
