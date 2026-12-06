// Fuzzy team-name score (0..1) used to pair our fixtures with FotMob's.

const TEAM_STOP_WORDS = new Set([
  "fc", "cf", "afc", "sc", "ac", "fk", "sk", "bk", "if", "cd", "ssc", "as", "ud",
  "rcd", "sv", "vfl", "vfb", "tsg", "club", "calcio", "de", "the",
]);

export function normalizeTeamName(value) {
  return String(value ?? "")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, " ")
    .split(" ")
    .filter((token) => token && !TEAM_STOP_WORDS.has(token))
    .join(" ")
    .trim();
}

export function nameScore(left, right) {
  const a = normalizeTeamName(left);
  const b = normalizeTeamName(right);
  if (!a || !b) {
    return 0;
  }
  if (a === b) {
    return 1;
  }
  if (a.includes(b) || b.includes(a)) {
    return 0.88;
  }

  const aTokens = new Set(a.split(" "));
  const bTokens = new Set(b.split(" "));
  let overlap = 0;
  for (const token of aTokens) {
    if (bTokens.has(token)) {
      overlap += 1;
    }
  }
  if (overlap === 0) {
    return 0;
  }
  return overlap / Math.max(aTokens.size, bTokens.size);
}
