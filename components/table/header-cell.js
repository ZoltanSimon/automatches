// Turns a plain <th> into the shared header without changing its size: the
// label becomes the sort button, and the controls ([sort | filter]) float in a
// small bar just above the header cell.
//   Mouse:    the bar shows while the header is hovered or has keyboard focus.
//   Touch:    tapping the header shows the bar (there is no hover).
// The bar is a popover, so it renders in the top layer (never clipped by the
// table's scroll box) but stays inside the <th> in the DOM, so Tab still goes
// label → sort → filter → next header.
// Sorted and filtered columns also show a small arrow / funnel next to the label.
import { iconElement } from "./icons.js";

const ARIA_SORT = { asc: "ascending", desc: "descending" };
const DIR_WORDS = { asc: "ascending", desc: "descending" };
const ORDINALS = ["first", "second", "third", "fourth", "fifth"];
const TOUCH_QUERY = "(hover: none), (pointer: coarse)";
const HIDE_DELAY_MS = 150;
const EDGE = 4;

const isTouch = () => window.matchMedia(TOUCH_QUERY).matches;
let shownHeader = null;

// A tap anywhere else closes the bar on touch screens.
document.addEventListener("pointerdown", (event) => {
  if (shownHeader && !shownHeader.th.contains(event.target) && !event.target.closest?.("dialog")) {
    shownHeader.hide({ force: true });
  }
}, true);

function arrowIcons(className) {
  const holder = document.createElement("span");
  holder.className = className;
  holder.setAttribute("aria-hidden", "true");
  holder.append(iconElement("arrowUp", "dt-icon-up"), iconElement("arrowDown", "dt-icon-down"));
  return holder;
}

export function enhanceHeader(th, column, { onSort, onOpenFilter }) {
  const align = getComputedStyle(th).textAlign;
  th.dataset.align = align === "center" ? "center" : align === "right" || align === "end" ? "end" : "start";
  th.classList.add("dt-th");

  const content = document.createElement("span");
  content.className = "dt-th__label";
  content.append(...th.childNodes);
  // Template indentation around an icon would wrap it onto a second line
  // inside the button; the cell's own whitespace never showed anyway.
  const isBlank = (node) => node?.nodeType === Node.TEXT_NODE && !node.textContent.trim();
  while (isBlank(content.firstChild)) content.firstChild.remove();
  while (isBlank(content.lastChild)) content.lastChild.remove();

  // Icon-only or abbreviated headers ("NPG") still get their full name read out.
  const visibleText = content.textContent.replace(/\s+/g, " ").trim();
  const extraName = document.createElement("span");
  extraName.className = "visually-hidden";
  if (!visibleText) extraName.textContent = column.label;
  else if (visibleText.toLowerCase() !== column.label.toLowerCase()) extraName.textContent = ` (${column.label})`;

  const sortState = document.createElement("span");
  sortState.className = "visually-hidden";

  // Always-visible state next to the label: arrow (+ rank) when sorted, funnel when filtered.
  const state = document.createElement("span");
  state.className = "dt-th__state";
  state.setAttribute("aria-hidden", "true");
  const stateArrow = arrowIcons("dt-th__arrow");
  const stateRank = document.createElement("span");
  stateRank.className = "dt-th__rank";
  const stateFilter = iconElement("funnel", "dt-th__filtered");
  state.append(stateArrow, stateRank, stateFilter);

  const inner = document.createElement("span");
  inner.className = "dt-th__inner";

  // --- Floating controls ------------------------------------------------------------
  const bar = document.createElement("div");
  bar.className = "dt-hctl";
  bar.setAttribute("popover", "manual");

  let barSort = null;
  if (column.sortable) {
    barSort = document.createElement("button");
    barSort.type = "button";
    barSort.className = "dt-hctl__btn dt-hctl__sort";
    barSort.dataset.next = column.firstDir;
    barSort.append(arrowIcons("dt-hctl__arrow"));
    barSort.addEventListener("click", (event) => onSort(column.key, { multi: event.shiftKey }));
    bar.append(barSort);
  }

  let filterButton = null;
  if (column.filter) {
    filterButton = document.createElement("button");
    filterButton.type = "button";
    filterButton.className = "dt-hctl__btn dt-filter-btn";
    filterButton.setAttribute("aria-haspopup", "dialog");
    filterButton.setAttribute("aria-expanded", "false");
    filterButton.append(iconElement("funnelOutline", "dt-filter-btn__off"), iconElement("funnel", "dt-filter-btn__on"));
    filterButton.addEventListener("click", () => onOpenFilter(column.key, filterButton));
    bar.append(filterButton);
  }

  // --- Show / hide / place the bar -----------------------------------------------------
  let hideTimer = null;
  const controls = {
    th,
    show() {
      clearTimeout(hideTimer);
      if (!bar.childElementCount) return;
      if (shownHeader && shownHeader !== controls) shownHeader.hide({ force: true });
      if (!bar.matches(":popover-open")) bar.showPopover();
      shownHeader = controls;
      place();
      window.addEventListener("scroll", place, true);
      window.addEventListener("resize", place);
    },
    hide({ force = false } = {}) {
      clearTimeout(hideTimer);
      // Keep the bar while its filter panel is open (focus returns to it after).
      if (!force && filterButton?.getAttribute("aria-expanded") === "true") return;
      if (bar.matches(":popover-open")) bar.hidePopover();
      if (shownHeader === controls) shownHeader = null;
      window.removeEventListener("scroll", place, true);
      window.removeEventListener("resize", place);
    },
  };
  const hideSoon = () => {
    clearTimeout(hideTimer);
    hideTimer = setTimeout(() => controls.hide(), HIDE_DELAY_MS);
  };

  // Above the header, lined up with its text; below it when there's no room above.
  function place() {
    const rect = th.getBoundingClientRect();
    const width = bar.offsetWidth;
    const height = bar.offsetHeight;
    const top = rect.top - height >= EDGE ? rect.top - height + 1 : rect.bottom - 1;
    const wanted = th.dataset.align === "start" ? rect.left
      : th.dataset.align === "end" ? rect.right - width
        : rect.left + rect.width / 2 - width / 2;
    const viewportWidth = document.documentElement.clientWidth;
    const left = Math.min(Math.max(EDGE, wanted), viewportWidth - EDGE - width);
    bar.style.top = `${Math.round(top)}px`;
    bar.style.left = `${Math.round(left)}px`;
  }

  // Mouse: sort on click. Touch: a tap opens the bar instead (sort is in the bar).
  const activate = (event) => {
    if (isTouch() && bar.childElementCount) {
      if (shownHeader === controls) controls.hide({ force: true });
      else controls.show();
      return;
    }
    if (column.sortable) onSort(column.key, { multi: event.shiftKey });
  };

  // --- Label / sort button ----------------------------------------------------------
  let sortButton = null;
  if (column.sortable || column.filter) {
    sortButton = document.createElement("button");
    sortButton.type = "button";
    sortButton.className = "dt-sort";
    sortButton.append(content, extraName, sortState, state);
    sortButton.addEventListener("click", activate);
    inner.append(sortButton);
  } else {
    inner.append(content, extraName);
  }

  th.replaceChildren(inner, bar);
  if (!th.hasAttribute("scope")) th.setAttribute("scope", "col");
  // A click on the cell's padding counts as a click on the label.
  th.addEventListener("click", (event) => {
    if (sortButton && (event.target === th || event.target === inner)) activate(event);
  });

  th.addEventListener("mouseenter", () => {
    if (!isTouch()) controls.show();
  });
  th.addEventListener("mouseleave", () => {
    if (!isTouch() && !th.contains(document.activeElement)) hideSoon();
  });
  th.addEventListener("focusin", () => {
    if (!isTouch()) controls.show();
  });
  th.addEventListener("focusout", (event) => {
    if (!th.contains(event.relatedTarget)) hideSoon();
  });
  th.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && shownHeader === controls) {
      controls.hide({ force: true });
      sortButton?.focus();
    }
  });

  return {
    filterButton,
    // Before focus goes back to the filter button (after its panel closes).
    showControls: () => controls.show(),
    // sorts: [{ key, dir }]; filterSummary: text when this column is filtered.
    update(sorts, filterSummary) {
      const position = sorts.findIndex((sort) => sort.key === column.key);
      const sort = sorts[position];
      th.classList.toggle("is-sorted", Boolean(sort));
      // APG: aria-sort belongs on one header only, the primary sort.
      if (sort && position === 0) th.setAttribute("aria-sort", ARIA_SORT[sort.dir]);
      else th.removeAttribute("aria-sort");

      stateArrow.dataset.dir = sort?.dir || "";
      stateRank.textContent = sort && sorts.length > 1 ? String(position + 1) : "";
      sortState.textContent = sort && position > 0
        ? `, sorted ${ORDINALS[position] || `#${position + 1}`}, ${DIR_WORDS[sort.dir]}`
        : "";
      if (barSort) {
        barSort.dataset.dir = sort?.dir || "";
        barSort.classList.toggle("is-active", Boolean(sort));
        barSort.setAttribute("aria-label", sort
          ? `Sort ${column.label}, now ${DIR_WORDS[sort.dir]}`
          : `Sort ${column.label}`);
      }

      th.classList.toggle("is-filtered", Boolean(filterSummary));
      if (filterButton) {
        filterButton.classList.toggle("is-active", Boolean(filterSummary));
        filterButton.setAttribute(
          "aria-label",
          filterSummary ? `Filter ${column.label}, active: ${filterSummary}` : `Filter ${column.label}`,
        );
      }
    },
  };
}

// Puts the original header content back, for code that copies the table's
// markup elsewhere (the admin image export draws table.outerHTML).
export function stripHeaderUi(table) {
  table.querySelectorAll("th.dt-th").forEach((th) => {
    const label = th.querySelector(".dt-th__label");
    if (label) th.replaceChildren(...label.childNodes);
    th.classList.remove("dt-th", "is-sorted", "is-filtered");
    th.removeAttribute("aria-sort");
  });
}
