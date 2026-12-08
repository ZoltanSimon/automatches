// UCL last-round simulator: predicted scores update the live standings and the
// play-off bracket. The standings table uses the shared table system
// (components/table) for sorting and filtering; "#" is always the official
// position (points, then goal difference), whatever the table is sorted by.
import { standingsFromTeamList } from "../components/league-standings.js";
import { createDataTable } from "../components/table/data-table.js";

const LEAGUE_ID = 2;
const TOP_ZONE = 8;
const PLAYOFF_ZONE = 24;
const NUMBER_COLUMNS = [
  ["wins", "W", "Won"],
  ["draws", "D", "Drawn"],
  ["losses", "L", "Lost"],
  ["gf", "GF", "Goals for"],
  ["ga", "GA", "Goals against"],
  ["gd", "GD", "Goal difference"],
  ["points", "Pts", "Points"],
];

// Ordered by points, then goal difference.
const baseStandings = await standingsFromTeamList(LEAGUE_ID);

function outcome(scored, conceded) {
  return {
    wins: scored > conceded ? 1 : 0,
    draws: scored === conceded ? 1 : 0,
    losses: scored < conceded ? 1 : 0,
    gf: scored,
    ga: conceded,
    points: scored > conceded ? 3 : scored === conceded ? 1 : 0,
  };
}

// A match counts once either score has been typed in; the other side is then 0.
function predictedResults() {
  const results = new Map();
  document.querySelectorAll("#matches tbody tr").forEach((row) => {
    const [homeInput, awayInput] = row.querySelectorAll(".score-pred");
    if (!homeInput || !awayInput || (homeInput.value === "" && awayInput.value === "")) {
      return;
    }
    const home = Number.parseInt(homeInput.value, 10) || 0;
    const away = Number.parseInt(awayInput.value, 10) || 0;
    results.set(homeInput.dataset.team, outcome(home, away));
    results.set(awayInput.dataset.team, outcome(away, home));
  });
  return results;
}

function currentStandings() {
  const results = predictedResults();
  return baseStandings
    .map((team) => {
      const result = results.get(String(team.id)) || outcome(0, 0);
      const played = results.has(String(team.id));
      const gf = team.total.goals + (played ? result.gf : 0);
      const ga = team.total.goalsAgainst + (played ? result.ga : 0);
      return {
        id: team.id,
        name: team.name,
        wins: team.wins + (played ? result.wins : 0),
        draws: team.draws + (played ? result.draws : 0),
        losses: team.losses + (played ? result.losses : 0),
        gf,
        ga,
        gd: gf - ga,
        points: team.total.points + (played ? result.points : 0),
      };
    })
    .sort((a, b) => b.points - a.points || b.gd - a.gd)
    .map((team, index) => ({ ...team, rank: index + 1 }));
}

function zoneClass(rank) {
  if (rank <= TOP_ZONE) return "ucl-zone-top";
  if (rank <= PLAYOFF_ZONE) return "ucl-zone-playoff";
  return "ucl-zone-out";
}

function renderStandingsTable(standings) {
  const escape = (text) => String(text).replace(/[&<>"]/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[char]);
  const headers = NUMBER_COLUMNS.map(([key, short, label]) => (
    `<th class="list-header" data-key="${key}" data-type="number" data-label="${label}" title="${label}">${short}</th>`
  )).join("");
  const rows = standings.map((team) => `
    <tr data-id="${team.id}" class="${zoneClass(team.rank)}">
      <td class="ucl-rank" data-cell="rank">${team.rank}</td>
      <td class="ucl-logo"><img src="/images/logos/${team.id}.png" alt="" width="30" height="30" class="logo-picture" /></td>
      <td class="ucl-team">${escape(team.name)}</td>
      ${NUMBER_COLUMNS.map(([key]) => `<td class="center-td" data-cell="${key}">${team[key]}</td>`).join("")}
    </tr>`).join("");

  document.getElementById("standings").innerHTML = `
    <div class="table-container">
      <table class="gf-table ucl-standings" id="league-standings" data-dt="teams" data-dt-manual>
        <thead>
          <tr class="main-table-header">
            <th class="list-header" data-key="rank" data-type="number" data-first-dir="asc" data-label="Position">#</th>
            <th class="list-header" colspan="2" data-key="team" data-type="text" data-label="Team" data-sticky>Team</th>
            ${headers}
          </tr>
        </thead>
        <tbody>${rows}</tbody>
      </table>
    </div>`;
  return document.getElementById("league-standings");
}

const initialStandings = currentStandings();
const table = renderStandingsTable(initialStandings);
const standingsTable = createDataTable(table, { noun: "teams", defaultSort: [{ key: "rank", dir: "asc" }] });

// Writes the new numbers into the rows, then lets the table re-sort/re-filter.
function updateStandings() {
  const standings = currentStandings();
  standings.forEach((team) => {
    const row = table.querySelector(`tr[data-id="${team.id}"]`);
    if (!row) return;
    row.className = zoneClass(team.rank);
    ["rank", ...NUMBER_COLUMNS.map(([key]) => key)].forEach((key) => {
      row.querySelector(`[data-cell="${key}"]`).textContent = team[key];
    });
  });
  standingsTable.refresh();
  updateBracket(standings);
}

document.querySelectorAll(".score-pred").forEach((input) => {
  input.addEventListener("input", updateStandings);
});

const updateBracket = (standings) => {
  const container = document.getElementById("left-bottom");
  if (!container) return;

  const getT = (rank) => {
    const team = standings[rank - 1];
    const name = team ? team.name : `TBD`;
    return `<div class="team-unit"><strong>${rank}.</strong> ${name}</div>`;
  };

  const paths = [
    { groupA: [21, 22], groupB: [11, 12], highSeed: [5, 6] },
    { groupA: [19, 20], groupB: [13, 14], highSeed: [3, 4] },
    { groupA: [23, 24], groupB: [9, 10], highSeed: [7, 8] },
    { groupA: [17, 18], groupB: [15, 16], highSeed: [1, 2] },
    { groupA: [22, 21], groupB: [12, 11], highSeed: [6, 5] },
    { groupA: [20, 19], groupB: [14, 13], highSeed: [4, 3] },
    { groupA: [24, 23], groupB: [10, 9], highSeed: [8, 7] },
    { groupA: [18, 17], groupB: [16, 15], highSeed: [2, 1] },
  ];

  let html = `<h2 style="color: #1d3557; margin: 0; margin-left: 4px;">Play-off Brackets</h2>`;

  paths.forEach((path, index) => {
    html += `
        <div class="path-group">
            <div class="bracket-flex">
                
                <div class="column prelim-col">
                    <div class="horizontal-pair">
                        ${getT(path.groupA[0])}
                        <div class="or-badge">OR</div>
                        ${getT(path.groupA[1])}
                    </div>
                    
                    <div class="vs-divider">VS</div>

                    <div class="horizontal-pair">
                        ${getT(path.groupB[0])}
                        <div class="or-badge">OR</div>
                        ${getT(path.groupB[1])}
                    </div>
                </div>

                <div class="arrow">➔</div>

                <div class="column seed-col">
                    <div class="high-seed-box">
                        <div class="seed-label">Winner plays:</div>
                        <div class="horizontal-pair no-border">
                            ${getT(path.highSeed[0])}
                            <div class="or-badge">OR</div>
                            ${getT(path.highSeed[1])}
                        </div>
                    </div>
                </div>

            </div>
        </div>`;
  });

  container.innerHTML = html;
};

updateBracket(initialStandings);
