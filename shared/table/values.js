// Value helpers shared by the browser tables and the Node services.
// Everything here is pure so it can be unit-tested and imported from both sides.

// Placeholders the templates print for "no value" ("-", "—", "N/A"). They must
// behave like a missing value: sorted last and never matching a filter.
const EMPTY_TOKENS = new Set(["", "-", "–", "—", "n/a", "na", "null", "undefined"]);

// Letters that NFD does not decompose but that fans type without the accent
// (Ødegaard, Łukasz, Đoković, Großkreutz).
const EXTRA_FOLDS = { ø: "o", ł: "l", đ: "d", ß: "ss", æ: "ae", œ: "oe", ı: "i", ð: "d", þ: "th" };
const EXTRA_FOLD_RE = /[øłđßæœıðþ]/g;
const COMBINING_MARKS_RE = /[̀-ͯ]/g;

export function isEmpty(value) {
  if (value === null || value === undefined) return true;
  if (typeof value === "number") return Number.isNaN(value);
  if (Array.isArray(value)) return value.length === 0 || value.every(isEmpty);
  return EMPTY_TOKENS.has(String(value).trim().toLowerCase());
}

// Lowercase, trimmed and without diacritics, so "Muller" finds "Müller".
export function foldText(value) {
  if (isEmpty(value)) return "";
  return String(value)
    .normalize("NFD")
    .replace(COMBINING_MARKS_RE, "")
    .toLowerCase()
    .replace(EXTRA_FOLD_RE, (ch) => EXTRA_FOLDS[ch])
    .trim();
}

const THOUSANDS_RE = /^-?\d{1,3}(,\d{3})+(\.\d+)?$/;

// Numbers as printed in cells: "1.5", "−2", "75%", "1,234". Returns null when
// the value is not a number, so it can be treated as empty.
export function toNumber(value) {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (isEmpty(value) || typeof value === "boolean") return null;
  let text = String(value).trim().replace(/−/g, "-").replace(/%$/, "").trim();
  if (THOUSANDS_RE.test(text)) text = text.replace(/,/g, "");
  if (text === "" || !/^[-+]?(\d+\.?\d*|\.\d+)(e[-+]?\d+)?$/i.test(text)) return null;
  const parsed = Number(text);
  return Number.isFinite(parsed) ? parsed : null;
}

const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2}))?.*)?$/;
const DMY_DATE_RE = /^(\d{1,2})[./](\d{1,2})[./](\d{4})$/;

// Dates as epoch milliseconds (UTC). Accepts ISO ("2025-08-01", "2025-08-01T19:00")
// and the dd/mm/yyyy or dd.mm.yyyy formats the templates print.
export function toDate(value) {
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.getTime();
  if (isEmpty(value) || typeof value !== "string") return null;
  const text = value.trim();
  let match = ISO_DATE_RE.exec(text);
  if (match) {
    const [, y, m, d, hh = "0", mm = "0", ss = "0"] = match;
    if (/[zZ]|[+-]\d{2}:?\d{2}$/.test(text)) {
      const parsed = Date.parse(text);
      return Number.isNaN(parsed) ? null : parsed;
    }
    return validDate(+y, +m, +d, +hh, +mm, +ss);
  }
  match = DMY_DATE_RE.exec(text);
  if (match) return validDate(+match[3], +match[2], +match[1]);
  return null;
}

function validDate(y, m, d, hh = 0, mm = 0, ss = 0) {
  const time = Date.UTC(y, m - 1, d, hh, mm, ss);
  const check = new Date(time);
  // Rejects 31/02 etc. instead of silently rolling over to March.
  return check.getUTCMonth() === m - 1 && check.getUTCDate() === d ? time : null;
}

const TRUE_TOKENS = new Set(["true", "yes", "y", "✓", "✔"]);
const FALSE_TOKENS = new Set(["false", "no", "n", "✗", "✘"]);

// Strict on purpose: "1"/"0" stay numbers, only explicit yes/no words count.
export function toBool(value) {
  if (typeof value === "boolean") return value;
  if (isEmpty(value)) return null;
  const text = String(value).trim().toLowerCase();
  if (TRUE_TOKENS.has(text)) return true;
  if (FALSE_TOKENS.has(text)) return false;
  return null;
}
