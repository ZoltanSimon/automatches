// Inline SVG icons for the table UI. currentColor keeps them on the token palette.
const svg = (body, size = 16) =>
  `<svg class="dt-icon" width="${size}" height="${size}" viewBox="0 0 16 16" aria-hidden="true" focusable="false">${body}</svg>`;

export const ICONS = {
  funnel: svg('<path fill="currentColor" d="M1.5 2h13L9.5 8v5.5l-3-1.75V8L1.5 2z"/>'),
  funnelOutline: svg('<path fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round" d="M2.25 2.75h11.5L9 8.25v4.5l-2-1.2v-3.3z"/>'),
  close: svg('<path fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" d="M4 4l8 8M12 4l-8 8"/>'),
  arrowUp: svg('<path fill="currentColor" d="M8 3l5 7H3z"/>', 12),
  arrowDown: svg('<path fill="currentColor" d="M8 13l5-7H3z"/>', 12),
};

export function iconElement(name, className = "") {
  const template = document.createElement("template");
  template.innerHTML = ICONS[name];
  const icon = template.content.firstElementChild;
  if (className) icon.classList.add(className);
  return icon;
}
