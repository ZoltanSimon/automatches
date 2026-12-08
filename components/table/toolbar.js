// The strip on top of a table: what the table covers and what is applied to it,
// on one line —
//   [page context, e.g. selected leagues] [count] [sort chip] [filter chips] [Reset all]
// plus a polite live region for screen readers.
//
// Page context: an element right before the table marked data-dt-context (e.g.
// the league chip from components/league-chips.js) is moved into the strip.
// The strip hides itself (CSS) when none of its parts has anything to show.
import { iconElement } from "./icons.js";
import { el } from "./filters/fields.js";

const ANNOUNCE_DELAY = 500;

function chipButton({ className, label, value, ariaLabel, onClick, icon }) {
  const button = el("button", { type: "button", className: `dt-chip ${className || ""}`.trim(), "aria-label": ariaLabel }, [
    icon,
    label ? el("span", { className: "dt-chip__key", text: label }) : null,
    el("span", { className: "dt-chip__value", text: value }),
    iconElement("close", "dt-chip__x"),
  ]);
  button.addEventListener("click", onClick);
  return el("li", {}, [button]);
}

export function createToolbar(anchor, { onRemoveFilter, onRemoveSort, onReset }) {
  const context = anchor.previousElementSibling?.hasAttribute("data-dt-context") ? anchor.previousElementSibling : null;
  const count = el("p", { className: "dt-status" });
  const chips = el("ul", { className: "dt-chips", "aria-label": "Sorting and filters" });
  const reset = el("button", { type: "button", className: "dt-reset", text: "Reset all" });
  const live = el("div", { className: "visually-hidden", "aria-live": "polite", "aria-atomic": "true" });
  const bar = el("div", { className: "dt-toolbar" }, [count, chips, reset, live]);
  if (context) {
    context.classList.add("dt-toolbar__context");
    bar.prepend(context);
  }
  anchor.before(bar);

  reset.addEventListener("click", onReset);
  let announceTimer = null;

  return {
    // filters: [{ key, label, summary }]; sort: { label, dir } when not the default order
    render({ shown, total, noun, filters, sort, showCount, canReset }) {
      count.hidden = !showCount && !filters.length;
      count.replaceChildren(
        el("strong", { className: "dt-status__num", text: shown.toLocaleString("en-GB") }),
        ...(shown !== total ? [" of ", total.toLocaleString("en-GB")] : []),
        ` ${noun}`,
      );

      const items = [];
      if (sort) {
        items.push(chipButton({
          className: "dt-chip--sort",
          value: sort.label,
          icon: iconElement(sort.dir === "asc" ? "arrowUp" : "arrowDown", "dt-chip__dir"),
          ariaLabel: `Sorted by ${sort.label}, ${sort.dir === "asc" ? "ascending" : "descending"}. Remove sorting`,
          onClick: onRemoveSort,
        }));
      }
      filters.forEach(({ key, label, summary }) => {
        items.push(chipButton({
          label,
          value: summary,
          ariaLabel: `Remove filter: ${label} ${summary}`,
          onClick: () => onRemoveFilter(key),
        }));
      });
      chips.replaceChildren(...items);
      chips.hidden = items.length === 0;
      reset.hidden = !canReset;
    },
    // Debounced so typing in a filter doesn't produce a burst of announcements.
    announce(text) {
      clearTimeout(announceTimer);
      announceTimer = setTimeout(() => {
        live.textContent = text;
      }, ANNOUNCE_DELAY);
    },
    // After a chip is removed its button is gone; keep keyboard focus nearby.
    focusFirstChip() {
      const first = chips.querySelector(".dt-chip");
      first?.focus();
      return Boolean(first);
    },
  };
}
