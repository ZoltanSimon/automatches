// Our league ID (API-Football) -> FotMob league ID. Checked on 2026-12-04 against each FotMob league
// page (name, country and teams). The club map and the FotMob match data are built from these leagues'
// fixture lists, so a league missing here gets no FotMob data. To add one, open
// fotmob.com/leagues/<id>/overview and check the name and teams before adding the pair.
export const FOTMOB_LEAGUE_IDS = new Map([
  // Europe: top five + second tiers
  [39, 47], // Premier League
  [40, 48], // Championship
  [140, 87], // La Liga
  [141, 140], // Segunda División
  [135, 55], // Serie A
  [136, 86], // Serie B
  [78, 54], // Bundesliga
  [61, 53], // Ligue 1
  // Europe: other leagues
  [88, 57], // Eredivisie
  [94, 61], // Liga Portugal
  [203, 71], // Süper Lig
  [144, 40], // Belgian Pro League
  [179, 64], // Scottish Premiership
  [207, 69], // Swiss Super League
  [218, 38], // Austrian Bundesliga
  [119, 46], // Danish Superliga
  [113, 67], // Allsvenskan
  [103, 59], // Eliteserien
  [244, 51], // Veikkausliiga
  [106, 196], // Ekstraklasa
  [345, 122], // Czech First League
  [210, 252], // HNL
  [197, 135], // Greek Super League
  [271, 212], // NB I
  [283, 189], // Liga I
  [286, 182], // Serbian SuperLiga
  [172, 270], // Bulgarian First League
  [373, 173], // Slovenian PrvaLiga
  [332, 176], // Slovak Niké Liga
  [318, 136], // Cyprus 1. Division
  [383, 127], // Ligat ha'Al
  [333, 441], // Ukrainian Premier League
  [235, 63], // Russian Premier League
  [357, 126], // League of Ireland Premier Division
  // Americas
  [253, 130], // MLS
  [262, 230], // Liga MX
  [71, 268], // Brasileirão
  [128, 112], // Liga Profesional Argentina
  [239, 274], // Primera A Colombia
  [268, 161], // Uruguay Primera
  // Asia, Africa, Oceania
  [98, 223], // J1 League
  [292, 9080], // K League 1
  [169, 120], // Chinese Super League
  [188, 113], // A-League
  [307, 536], // Saudi Pro League
  [233, 519], // Egyptian Premier League
  [288, 537], // South African PSL
  [200, 530], // Botola Pro
  // European cups
  [2, 42], // Champions League
  [3, 73], // Europa League
  [848, 10216], // Conference League
]);

// "2026/2027", "2026", "2026 - Clausura", "2026/2027 - Apertura" -> 2026 (our season numbering).
export function seasonYearFromFotmob(label) {
  const match = String(label || "").match(/^(\d{4})/);
  return match ? Number(match[1]) : null;
}
