// Column specs for tables that are sorted/filtered on the server. The browser
// (data-dt-spec="players") and the Node services read the same list, so a
// column's type and filter kind can't drift apart between the two.
//
//   field:        object property to read on the server, when it differs from key
//   compareName:  named comparator (components/table/presets.js on the client,
//                 passed explicitly on the server)

const numberColumns = (keys) => keys.map((key) => ({ key, type: "number" }));

export const PLAYER_COLUMNS = [
  { key: "name", type: "text" },
  // Sorted by name; the id is a second value so old links (nation~eq~<id>) still match.
  { key: "nation", type: "category", filter: "select", firstDir: "asc" },
  { key: "position", type: "category", filter: "select", compareName: "position" },
  { key: "secondaryPosition", type: "category", filter: "select", compareName: "position" },
  { key: "club", type: "text", field: "clubName" },
  ...numberColumns([
    "apps", "goals", "npg", "assists", "ga", "gap90", "avRating", "minutes", "starts",
    "substituteApps", "captainApps",
  ]),
  // Several numbers ("7, 11") read best as text with numeric collation.
  { key: "shirtNumbers", type: "text" },
  { key: "pens", type: "number", field: "penalties" },
  ...numberColumns([
    "penaltiesWon", "penaltiesCommitted", "penaltiesMissed", "penaltiesSaved", "shotsTotal",
    "shotsOn", "offsides", "dribblesAttempts", "dribblesSucc", "dribblesPast", "duelsTotal",
    "duelsWon", "keyPasses", "passes", "passesAccurate", "passAccuracy", "foulsAgainst",
    "foulsCommited", "blocks", "interceptions", "tackles", "yellowCards", "redCards",
    "goalsConceded", "goalkeeperSaves", "age",
  ]),
];

// Each For/Against pair: [for key, against key]; values live in team.total.
const TEAM_PAIRS = [
  ["goals", "goalsAgainst"],
  ["xG", "xGA"],
  ["corners", "cornersAgainst"],
  ["shotsOnGoal", "shotsOnGoalAgainst"],
  ["fouls", "foulsAgainst"],
  ["yellowCards", "yellowCardsAgainst"],
  ["redCards", "redCardsAgainst"],
  ["offsides", "offsidesAgainst"],
];

export const TEAM_COLUMNS = [
  { key: "name", type: "text" },
  // Sorted and filtered by points from the last five matches.
  { key: "form", type: "number", field: "last5.points" },
  { key: "played", type: "number" },
  { key: "elo", type: "number" },
  { key: "avgRating", type: "number", field: "total.avgRating" },
  { key: "winPercentage", type: "number", field: "total.winPercentage" },
  { key: "possession", type: "number", field: "perGame.possession" },
  ...TEAM_PAIRS.flatMap(([forKey, againstKey]) => [
    { key: forKey, type: "number", field: `total.${forKey}` },
    { key: againstKey, type: "number", field: `total.${againstKey}` },
  ]),
];

// Old Top Teams links named a pair by its stat plus a column index; odd
// indexes (9, 11, …) were the "against" column.
export function resolveLegacyTeamKey(stat, columnIndex) {
  const pair = TEAM_PAIRS.find(([forKey]) => forKey === stat);
  if (!pair) return stat;
  const index = Number.parseInt(columnIndex, 10);
  return Number.isFinite(index) && index % 2 === 1 ? pair[1] : pair[0];
}

// Server-side value of a column: column.field may be a dotted path.
export function specValue(item, column) {
  const path = (column?.field || column?.key || "").split(".");
  return path.reduce((value, part) => (value == null ? value : value[part]), item);
}

// Fee is in € millions (parsed from texts like "€ 1.5M"); Free / Loan count as empty.
export const TRANSFER_COLUMNS = [
  { key: "player", type: "text" },
  { key: "from", type: "text" },
  { key: "to", type: "text" },
  { key: "date", type: "date" },
  { key: "fee", type: "number" },
];

export const TABLE_SPECS = {
  players: PLAYER_COLUMNS,
  teams: TEAM_COLUMNS,
  transfers: TRANSFER_COLUMNS,
};

// Translators for old link formats, by spec name.
export const LEGACY_KEY_RESOLVERS = {
  teams: resolveLegacyTeamKey,
};
