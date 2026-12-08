// WCAG 2.2 AA contrast of the colour pairs the table UI uses (css/_data-table.scss).
// Reads the real values from css/_tokens.scss, so changing a brand colour that
// breaks a pair fails here. Text needs 4.5:1; icons, borders and focus rings 3:1.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const tokensFile = fs.readFileSync(path.join(__dirname, "../css/_tokens.scss"), "utf8");

// "$dark-blue: #1d3557;" → { "dark-blue": "#1d3557" }, following "$ink: $text-color;" aliases.
function readTokens(source) {
  const raw = Object.fromEntries([...source.matchAll(/^\$([\w-]+):\s*([^;]+);/gm)].map(([, name, value]) => [name, value.trim()]));
  const resolve = (value) => (value.startsWith("$") ? resolve(raw[value.slice(1)]) : value);
  return Object.fromEntries(Object.keys(raw).map((name) => [name, resolve(raw[name])]));
}

const t = readTokens(tokensFile);

function rgb(hex) {
  const value = hex.replace("#", "");
  const full = value.length === 3 ? [...value].map((c) => c + c).join("") : value;
  return [0, 2, 4].map((i) => parseInt(full.slice(i, i + 2), 16));
}

function luminance(hex) {
  const [r, g, b] = rgb(hex).map((c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a, b) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

// Colour of `fg` drawn at `alpha` over `bg` (for the dimmed hover-hint arrow).
function blend(fg, bg, alpha) {
  const f = rgb(fg);
  const b = rgb(bg);
  return `#${f.map((c, i) => Math.round(c * alpha + b[i] * (1 - alpha)).toString(16).padStart(2, "0")).join("")}`;
}

const TEXT = 4.5;
const NON_TEXT = 3;

const pairs = [
  ["header text and icons", t["lightest-blue"], t["dark-blue"], TEXT],
  ["sorted header text", t["lightest-blue"], t.blue, TEXT],
  ["active filter / sorted arrow", t["dark-blue"], t["light-blue"], TEXT],
  ["hover-hint arrow (75% opacity)", blend(t["lightest-blue"], t["dark-blue"], 0.75), t["dark-blue"], NON_TEXT],
  ["focus ring on header", t["lightest-blue"], t["dark-blue"], NON_TEXT],
  ["focus ring on page", t["focus-ring"], t.white, NON_TEXT],
  ["count text on card", t["ink-muted"], t.surface, TEXT],
  ["count text on page", t["ink-muted"], t["page-bg"], TEXT],
  ["table bar labels (count, leagues)", t["light-blue"], t["dark-blue"], TEXT],
  ["table bar filter chip", t["dark-blue"], t["light-blue"], TEXT],
  ["chip text", t["dark-blue"], t["lightest-blue"], TEXT],
  ["chip hover", t["dark-blue"], t["light-blue"], TEXT],
  ["panel text", t.ink, t.white, TEXT],
  ["panel title / ghost buttons", t["dark-blue"], t.white, TEXT],
  ["panel footer buttons", t["dark-blue"], t.surface, TEXT],
  ["primary button", t["lightest-blue"], t["dark-blue"], TEXT],
  ["primary button hover", t["lightest-blue"], t.blue, TEXT],
  ["input border", t["input-border"], t.white, NON_TEXT],
  ["row text", t.ink, t.surface, TEXT],
  ["row text (even rows)", t.ink, t["surface-alt"], TEXT],
  ["row text (hover)", t.ink, t["row-hover"], TEXT],
  ["UCL top zone", t.white, t.blue, TEXT],
  ["UCL play-off zone", t.ink, t["light-blue"], TEXT],
];

for (const [name, fg, bg, minimum] of pairs) {
  test(`contrast: ${name} (${fg} on ${bg}) ≥ ${minimum}:1`, () => {
    assert.ok(fg && bg, `missing token for ${name}`);
    const ratio = contrast(fg, bg);
    assert.ok(ratio >= minimum, `${name}: ${ratio.toFixed(2)}:1 is below ${minimum}:1`);
  });
}
