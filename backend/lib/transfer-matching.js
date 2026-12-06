// Name, club and fee helpers shared by the transfer importers
// (backend/scripts/import-transfermarkt-fees.js, backend/services/fotmob-transfers-service.js).

export const DAY_MS = 24 * 60 * 60 * 1000;

export function normalize(value) {
  return String(value || "")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/ø/gi, "o")
    .replace(/æ/gi, "ae")
    .replace(/ß/g, "ss")
    .replace(/[đð]/gi, "d")
    .replace(/ł/gi, "l")
    .replace(/ı/g, "i")
    .toLowerCase();
}

export function tokens(value) {
  return normalize(value).split(/[^a-z0-9]+/).filter(Boolean);
}

// The leading initial of an abbreviated name ("N. Kanté" -> "n"), or null.
export function nameInitial(name) {
  const initial = (String(name || "").match(/^\s*(\p{L})\.\s/u) || [])[1];
  return initial ? normalize(initial) : null;
}

// Short club names (Transfermarkt, FotMob) vs API-Football's mostly full ones.
const CLUB_ALIASES = [
  [/\bman utd\b/, "manchester united"],
  [/\bman city\b/, "manchester city"],
  [/\bspurs\b/, "tottenham"],
  [/\blafc\b/, "los angeles"],
  [/\bwolves\b/, "wolverhampton"],
  [/\bnott ?m\b/, "nottingham"],
  [/^atletico$/, "atletico madrid"],
  [/^athletic$/, "athletic bilbao"],
  [/^real$/, "real madrid"],
  [/^sociedad$/, "real sociedad"],
  [/\bsheff\b/, "sheffield"],
  [/\bpsg\b/, "paris saint germain"],
  [/\bmunchen\b/, "munich"],
  [/\bkoln\b/, "cologne"],
  [/\bbayern\b/, "bayern munich"],
  [/\binter milan\b/, "inter"],
  [/\bac milan\b/, "milan"],
  [/\bbrighton\b/, "brighton hove"],
  [/\bwest brom\b/, "west bromwich"],
  [/\bqpr\b/, "queens park rangers"],
  [/\bgladbach\b/, "monchengladbach"],
  [/\bleverkusen\b/, "bayer leverkusen"],
  [/\bfrankfurt\b/, "eintracht frankfurt"],
  [/\bsporting\b/, "sporting cp"],
  [/\bolympiacos\b/, "olympiakos"],
];

const CLUB_STOP_WORDS = new Set([
  "fc", "cf", "afc", "sc", "ac", "fk", "sk", "bk", "if", "cd", "ssc", "as", "ud", "rcd", "sv", "vfl",
  "vfb", "tsg", "club", "calcio", "de", "the", "1", "1899", "1909", "1846", "04", "05", "09", "fsv",
  "sad", "cp", "ca", "rc", "us", "ss", "and", "hove", "albion", "football",
]);
// Shared by many clubs, so they don't count as a match on their own.
const CLUB_WEAK_WORDS = new Set([
  "real", "atletico", "athletic", "united", "city", "sporting", "racing", "olympique", "dynamo",
  "dinamo", "deportivo", "union", "town", "county", "rovers", "wanderers", "fc", "st", "saint",
  "inter", "national", "nacional", "independiente", "santa", "san", "new", "stade", "royal", "sport",
  "sports", "sportif", "sportiva", "esporte", "clube", "futebol", "futbol", "borussia", "eintracht",
  "red", "bull", "rb", "spartak", "lokomotiv", "hapoel", "maccabi", "beitar", "america", "santos",
  "universidad", "universitario", "deportes", "slavia", "sparta", "young", "boys", "olympic",
  "olimpia", "academy", "sociedad", "esportivo", "cultural", "victoria", "vitoria", "zvezda",
]);
const YOUTH_MARKER = /\b(u1[5-9]|u2[0-3]|ii|b|youth|yth|reserves|jugend|primavera|sub ?\d\d)\b/;
const WOMEN_MARKER = /\b(w|women|womens|femenino|feminino|feminin|feminine|ladies|frauen|dames|damer)\b/;

export function clubKey(name) {
  let value = normalize(name).replace(/[^a-z0-9 ]+/g, " ").replace(/\s+/g, " ").trim();
  for (const [pattern, replacement] of CLUB_ALIASES) {
    value = value.replace(pattern, replacement);
  }
  const youth = (value.match(YOUTH_MARKER) || [""])[0].replace(/^yth$/, "youth");
  const words = new Set(value.split(" ").filter((word) => word && !CLUB_STOP_WORDS.has(word)));
  return { words, youth, full: [...words].join(" ") };
}

// True when the name carries a youth, reserve or women's-team marker ("Arsenal Women", "Ajax II").
export function isYouthOrWomenTeam(name) {
  const value = normalize(name).replace(/[^a-z0-9 ]+/g, " ");
  return YOUTH_MARKER.test(value) || WOMEN_MARKER.test(value);
}

function editDistance(a, b) {
  const previous = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i += 1) {
    let diagonal = previous[0];
    previous[0] = i;
    for (let j = 1; j <= b.length; j += 1) {
      const above = previous[j];
      previous[j] = Math.min(previous[j] + 1, previous[j - 1] + 1, diagonal + (a[i - 1] === b[j - 1] ? 0 : 1));
      diagonal = above;
    }
  }
  return previous[b.length];
}

// Long words may differ by transliteration ("Qadsiah" / "Qadisiyah", "Taawoun" / "Taawon").
export function wordsMatch(a, b) {
  if (a === b) return true;
  return a.length >= 6 && b.length >= 6 && a[0] === b[0] && editDistance(a, b) <= 2;
}

// Both arguments are clubKey() results.
export function clubsMatch(a, b) {
  if (!a.full || !b.full) return false;
  if (a.youth !== b.youth) return false;
  if (a.full === b.full) return true;
  for (const word of a.words) {
    if (word.length < 3 || CLUB_WEAK_WORDS.has(word)) continue;
    for (const other of b.words) {
      if (!CLUB_WEAK_WORDS.has(other) && wordsMatch(word, other)) return true;
    }
  }
  return false;
}

// Every written-out token of `ours` (first + last name, initials skipped) must appear in `theirs`.
// Used where a wrong match would create a new row, so initial-only names ("D. Smith") never pass.
export function fullNameMatch(ours, theirs) {
  const ourTokens = tokens(ours).filter((token) => token.length >= 2);
  const theirTokens = tokens(theirs);
  if (ourTokens.length < 2 || theirTokens.length < 2) {
    return false;
  }
  return ourTokens.every((token) => theirTokens.some((other) => wordsMatch(token, other)));
}

// ---------------------------------------------------------------------------------------------
// Fees and transfer types

export function formatFee(euros) {
  if (euros >= 1e6) return `€ ${Number((euros / 1e6).toFixed(2))}M`;
  return `€ ${Math.round(euros / 1e3)}K`;
}

export const hasAmount = (type) => /[0-9]/.test(String(type || ""));

// "€ 105M" -> 105000000, "Loan € 500K" -> 500000; null when there is no amount.
export function parseFeeEuros(type) {
  const match = String(type || "").match(/([0-9]+(?:\.[0-9]+)?)\s*([MmKk])?/);
  if (!match) return null;
  const amount = Number(match[1]);
  const unit = (match[2] || "").toUpperCase();
  return unit === "M" ? amount * 1e6 : unit === "K" ? amount * 1e3 : amount;
}

// Types that say no fee was paid; a fee from elsewhere would contradict them.
export const NO_FEE_TYPE = /free|return|back from|end of|raise|career|trial/i;
export const LOAN_TYPE = /^\s*loan\s*$/i;
export const FREE_TYPE = /^\s*(€\s*)?free( agent| transfer)?(\s*€)?\s*$/i;
// Types that say nothing at all about the move.
export const PLACEHOLDER_TYPE = /^\s*(|-+|–+|—+|n\/a|transfer)\s*$/i;
