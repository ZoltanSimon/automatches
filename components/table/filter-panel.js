// One filter panel shared by every table on the page.
//
// It is a modal <dialog> in both layouts: that gives focus containment, Escape
// to close, the top layer (never clipped by a scrolling table) and focus going
// back to the trigger. On desktop it is anchored under the filter button with a
// clear backdrop; on phones and touch screens it is a bottom sheet.
import { iconElement } from "./icons.js";
import { el, uid } from "./filters/fields.js";

const SHEET_QUERY = "(max-width: 600px), (pointer: coarse)";
const GAP = 6;
const MARGIN = 8;
const supportsAnchor = typeof CSS !== "undefined" && CSS.supports?.("anchor-name: --dt-anchor");

let dialog = null;
let parts = null;
let current = null;

function build() {
  const titleId = uid("dt-panel-title");
  parts = {
    title: el("h2", { className: "dt-panel__title", id: titleId }),
    close: el("button", { type: "button", className: "dt-icon-btn dt-panel__close", "aria-label": "Close filter" }, [iconElement("close")]),
    body: el("div", { className: "dt-panel__body" }),
    status: el("p", { className: "dt-panel__status", role: "status" }),
    clear: el("button", { type: "button", className: "dt-btn dt-btn--ghost", text: "Clear filter" }),
    done: el("button", { type: "button", className: "dt-btn dt-btn--primary", text: "Done" }),
  };
  dialog = el("dialog", { className: "dt-panel", "aria-labelledby": titleId }, [
    el("div", { className: "dt-panel__inner" }, [
      el("div", { className: "dt-panel__head" }, [parts.title, parts.close]),
      parts.body,
      parts.status,
      el("div", { className: "dt-panel__foot" }, [parts.clear, parts.done]),
    ]),
  ]);
  document.body.append(dialog);

  parts.close.addEventListener("click", () => closeFilterPanel());
  parts.done.addEventListener("click", () => closeFilterPanel({ submit: true }));
  parts.clear.addEventListener("click", () => {
    current?.onClear();
    closeFilterPanel();
  });
  // A click on the dialog element itself (not its content) is a backdrop click.
  dialog.addEventListener("click", (event) => {
    if (event.target === dialog) closeFilterPanel();
  });
  // Enter in a text field means "I'm done" (and "apply" for server tables).
  dialog.addEventListener("keydown", (event) => {
    // Escape always closes the panel. Without this, Escape in a filled search
    // box only clears the box (the browser's own behaviour) and the panel stays.
    if (event.key === "Escape") {
      event.preventDefault();
      closeFilterPanel();
      return;
    }
    if (event.key === "Enter" && event.target.matches("input:not([type=checkbox]):not([type=radio])")) {
      event.preventDefault();
      closeFilterPanel({ submit: true });
    }
  });
  dialog.addEventListener("close", onClosed);
}

function position() {
  if (!current || dialog.classList.contains("dt-panel--sheet") || supportsAnchor) return;
  const rect = current.anchor.getBoundingClientRect();
  const width = dialog.offsetWidth;
  const height = dialog.offsetHeight;
  const below = rect.bottom + GAP;
  const top = below + height <= window.innerHeight - MARGIN || rect.top - GAP - height < MARGIN
    ? Math.min(below, Math.max(MARGIN, window.innerHeight - MARGIN - height))
    : rect.top - GAP - height;
  const left = Math.min(Math.max(MARGIN, rect.left + rect.width / 2 - width / 2), window.innerWidth - MARGIN - width);
  dialog.style.top = `${Math.round(top)}px`;
  dialog.style.left = `${Math.round(left)}px`;
}

function onClosed() {
  if (!current) return;
  const { trigger, anchor, onClose, onBeforeFocus, submit } = current;
  window.removeEventListener("resize", position);
  window.removeEventListener("scroll", position, true);
  trigger.setAttribute("aria-expanded", "false");
  anchor.style.removeProperty("anchor-name");
  current = null;
  parts.body.replaceChildren();
  onClose?.({ submit: Boolean(submit) });
  onBeforeFocus?.();
  trigger.focus({ preventScroll: true });
}

// Opens the panel for one column.
//   trigger:   the button that opened it (gets focus back on close)
//   anchor:    what the panel sits under (the header cell)
//   filterUi:  { element, focus(), flush() } from components/table/filters/*
//   live:      true for client tables (filters apply while typing),
//              false for server tables (applied on "Apply")
export function openFilterPanel({ trigger, anchor = trigger, title, filterUi, live, onClear, onClose, onBeforeFocus }) {
  if (!dialog) build();
  if (current) closeFilterPanel();

  current = { trigger, anchor, onClear, onClose, onBeforeFocus, filterUi, submit: false };
  parts.title.textContent = title;
  parts.body.replaceChildren(filterUi.element);
  parts.done.textContent = live ? "Done" : "Apply";
  parts.status.textContent = "";

  const sheet = window.matchMedia(SHEET_QUERY).matches;
  dialog.classList.toggle("dt-panel--sheet", sheet);
  dialog.classList.toggle("dt-panel--anchored", !sheet && supportsAnchor);
  dialog.style.removeProperty("top");
  dialog.style.removeProperty("left");
  if (!sheet && supportsAnchor) anchor.style.setProperty("anchor-name", "--dt-filter-anchor");

  trigger.setAttribute("aria-expanded", "true");
  dialog.showModal();
  position();
  window.addEventListener("resize", position);
  window.addEventListener("scroll", position, true);
  filterUi.focus();
}

export function closeFilterPanel({ submit = false } = {}) {
  if (!current || !dialog.open) return;
  current.filterUi.flush?.();
  current.submit = submit;
  dialog.close();
}

// Result line inside the panel ("Showing 24 of 312 players"). The page's own
// live region sits behind the modal, so the panel announces its own count.
export function setFilterPanelStatus(text) {
  if (current && parts) parts.status.textContent = text;
}

export function isFilterPanelOpenFor(trigger) {
  return Boolean(current && current.trigger === trigger);
}
